import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import { deleteSetting, maskSecret, upsertSetting } from '../config/runtime';
import {
  deleteUserData,
  extractJellyfinAuth,
  generateId as generateCatalogId,
  syncAllLiveTv,
} from '@tftt/airfin-core';
import {
  COLLECTION_TYPES,
  libraries,
  liveTvSources,
  mediaItems,
  playbackHistory,
  storageConfigs,
  syncState,
  userSessions,
  users,
  type LibraryRow,
} from '../db';
import { GoogleDriveProvider } from '../storage/gdrive';
import { MockStorageProvider } from '../storage/mock';
import type { AppContext } from '../types/context';
import type { StorageConfigItem } from '../types/env';
import { generateId, generateToken, hashPassword, timingSafeEqual } from '../utils/crypto';

const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

const toIso = (instant: number): string => new Date(instant).toISOString();

const libraryJson = (library: LibraryRow) => ({
  id: library.id,
  name: library.name,
  collectionType: library.collectionType,
  storageId: library.storageId,
  rootFolderId: library.rootFolderId,
  createdAt: toIso(library.createdAt),
  updatedAt: toIso(library.updatedAt),
});

const requireAdminAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const authHeader = c.req.header('Authorization') ?? '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const adminHeaderToken = c.req.header('X-Admin-Token') ?? '';
  const { token: jellyfinToken } = extractJellyfinAuth(c);

  const candidateToken = adminHeaderToken || bearerToken || jellyfinToken || '';

  // 1. Check ADMIN_TOKEN if configured
  const expectedAdminToken = c.env.ADMIN_TOKEN;
  if (
    expectedAdminToken &&
    candidateToken &&
    timingSafeEqual(candidateToken, expectedAdminToken)
  ) {
    await next();
    return;
  }

  // 2. Check authenticated admin user session token
  if (candidateToken) {
    const db = c.get('db');
    const rows = await db
      .select({ user: users })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .where(eq(userSessions.token, candidateToken))
      .limit(1);

    if (rows[0]?.user.isAdmin) {
      c.set('currentUser', rows[0].user);
      c.set('authToken', candidateToken);
      await next();
      return;
    }
  }

  return c.json({ error: 'Unauthorized admin request' }, 401);
};

interface PendingOAuthState {
  storageId: string;
  name: string;
  clientId: string;
  clientSecret: string;
  returnTo: string;
}

export function createAdminRoutes(): Hono<AppContext> {
  const app = new Hono<AppContext>();

  // =========================================================
  // Public Setup Bootstrap API (safe status + 0-user init)
  // =========================================================

  app.get('/api/setup/status', async (c) => {
    const db = c.get('db');
    const [allUsers, allLibs, dbStorages] = await Promise.all([
      db.select({ id: users.id }).from(users),
      db.select({ id: libraries.id }).from(libraries).where(isNull(libraries.deletedAt)),
      db.select({ id: storageConfigs.id }).from(storageConfigs),
    ]);
    const settings = c.get('runtimeSettings');
    const storageCount = Math.max(dbStorages.length, c.get('storageRegistry').listIds().length);

    return c.json({
      initialized: allUsers.length > 0,
      setupCompleted: settings.setupCompleted || (allUsers.length > 0 && allLibs.length > 0),
      userCount: allUsers.length,
      storageCount,
      libraryCount: allLibs.length,
      hasTmdb: Boolean(settings.tmdbApiKey),
      serverName: settings.serverName,
    });
  });

  app.post('/api/setup/init', async (c) => {
    const db = c.get('db');
    const existingUsers = await db.select({ id: users.id }).from(users).limit(1);
    if (existingUsers.length > 0) {
      return c.json({ error: 'Server is already initialized' }, 403);
    }

    const body = (await c.req.json()) as {
      username?: string;
      password?: string;
      serverName?: string;
    };
    const username = body.username?.trim();
    const password = body.password ?? '';
    if (!username || password.length < 4) {
      return c.json({ error: '用户名不能为空且密码至少 4 位' }, 400);
    }

    if (body.serverName?.trim()) {
      await upsertSetting(db, 'server_name', body.serverName.trim());
    }

    const { hash, salt } = await hashPassword(password);
    const now = new Date().toISOString();
    const userId = generateId();

    await db.insert(users).values({
      id: userId,
      username,
      passwordHash: hash,
      passwordSalt: salt,
      isAdmin: true,
      allowedLibraryIds: null,
      createdAt: now,
      updatedAt: now,
    });

    const token = generateToken();
    await db.insert(userSessions).values({
      token,
      userId,
      client: 'Airfin Setup',
      deviceName: 'Web Browser',
      deviceId: generateId(),
      appVersion: '1.0.0',
      createdAt: now,
      lastActiveAt: now,
    });

    return c.json(
      {
        ok: true,
        token,
        user: { id: userId, username, isAdmin: true },
      },
      201,
    );
  });

  app.post('/api/setup/complete', requireAdminAuth, async (c) => {
    await upsertSetting(c.get('db'), 'setup_completed', 'true');
    return c.json({ ok: true });
  });

  // =========================================================
  // Public Google OAuth2 Callback (validated by KV state)
  // =========================================================

  app.get('/api/oauth/gdrive/callback', async (c) => {
    const code = c.req.query('code');
    const stateKey = c.req.query('state');
    const oauthError = c.req.query('error');

    const renderResult = (redirectUrl: string, errorMsg?: string) => {
      if (errorMsg) {
        const sep = redirectUrl.includes('?') ? '&' : '?';
        return c.redirect(`${redirectUrl}${sep}oauth_error=${encodeURIComponent(errorMsg)}`, 302);
      }
      return c.redirect(redirectUrl, 302);
    };

    if (oauthError) {
      return renderResult('/setup?step=3', `Google 授权取消或失败: ${oauthError}`);
    }
    if (!code || !stateKey) {
      return renderResult('/setup?step=3', '缺少 OAuth code 或 state 参数');
    }

    const rawState = await c.env.KV.get(`oauth:gdrive:${stateKey}`);
    if (!rawState) {
      return renderResult('/setup?step=3', 'OAuth state 已过期或无效，请重试');
    }
    await c.env.KV.delete(`oauth:gdrive:${stateKey}`);

    const pending = JSON.parse(rawState) as PendingOAuthState;
    const origin = new URL(c.req.url).origin;
    const redirectUri = `${origin}/api/oauth/gdrive/callback`;

    const tokenRes = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: pending.clientId,
        client_secret: pending.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      return renderResult(pending.returnTo, `换取 Token 失败: ${errText.slice(0, 160)}`);
    }

    const tokenData = (await tokenRes.json()) as {
      refresh_token?: string;
      access_token?: string;
    };
    if (!tokenData.refresh_token) {
      return renderResult(
        pending.returnTo,
        'Google 未返回 refresh_token，请在 Google 账号权限里移除本应用后重试授权',
      );
    }

    const db = c.get('db');
    const now = new Date().toISOString();
    const configPayload: StorageConfigItem = {
      id: pending.storageId,
      type: 'gdrive',
      clientId: pending.clientId,
      clientSecret: pending.clientSecret,
      refreshToken: tokenData.refresh_token,
    };

    const [existing] = await db
      .select()
      .from(storageConfigs)
      .where(eq(storageConfigs.id, pending.storageId))
      .limit(1);

    if (existing) {
      await db
        .update(storageConfigs)
        .set({
          name: pending.name,
          type: 'gdrive',
          configJson: JSON.stringify(configPayload),
          updatedAt: now,
        })
        .where(eq(storageConfigs.id, pending.storageId));
    } else {
      await db.insert(storageConfigs).values({
        id: pending.storageId,
        name: pending.name,
        type: 'gdrive',
        configJson: JSON.stringify(configPayload),
        createdAt: now,
        updatedAt: now,
      });
    }

    if (tokenData.access_token) {
      await c.env.KV.put(`gdrive:token:${pending.storageId}`, tokenData.access_token, {
        expirationTtl: 3000,
      });
    }

    const sep = pending.returnTo.includes('?') ? '&' : '?';
    return c.redirect(
      `${pending.returnTo}${sep}oauth=ok&storageId=${encodeURIComponent(pending.storageId)}`,
      302,
    );
  });

  // All /api/admin/* endpoints require either ADMIN_TOKEN or an admin user session
  app.use('/api/admin/*', requireAdminAuth);

  // =========================================================
  // System Settings (TMDB, Server Name, Webhook Secrets)
  // =========================================================

  app.get('/api/admin/settings', (c) => {
    const settings = c.get('runtimeSettings');
    return c.json({
      serverName: settings.serverName,
      tmdbLanguage: settings.tmdbLanguage,
      hasTmdbApiKey: Boolean(settings.tmdbApiKey),
      tmdbApiKeyMasked: maskSecret(settings.tmdbApiKey),
      hasWebhookSecret: Boolean(settings.webhookSecret),
      webhookSecretMasked: maskSecret(settings.webhookSecret),
      hasHolyarrsSecret: Boolean(settings.holyarrsWebhookSecret),
      holyarrsSecretMasked: maskSecret(settings.holyarrsWebhookSecret),
    });
  });

  app.put('/api/admin/settings', async (c) => {
    const body = (await c.req.json()) as {
      serverName?: string;
      tmdbApiKey?: string;
      tmdbLanguage?: string;
      webhookSecret?: string;
      holyarrsWebhookSecret?: string;
    };
    const db = c.get('db');

    if (body.serverName !== undefined && body.serverName.trim()) {
      await upsertSetting(db, 'server_name', body.serverName.trim());
    }
    if (body.tmdbLanguage !== undefined && body.tmdbLanguage.trim()) {
      await upsertSetting(db, 'tmdb_language', body.tmdbLanguage.trim());
    }
    if (body.tmdbApiKey !== undefined) {
      const trimmed = body.tmdbApiKey.trim();
      if (trimmed) await upsertSetting(db, 'tmdb_api_key', trimmed);
      else await deleteSetting(db, 'tmdb_api_key');
    }
    if (body.webhookSecret !== undefined) {
      const trimmed = body.webhookSecret.trim();
      if (trimmed) await upsertSetting(db, 'webhook_secret', trimmed);
      else await deleteSetting(db, 'webhook_secret');
    }
    if (body.holyarrsWebhookSecret !== undefined) {
      const trimmed = body.holyarrsWebhookSecret.trim();
      if (trimmed) await upsertSetting(db, 'holyarrs_webhook_secret', trimmed);
      else await deleteSetting(db, 'holyarrs_webhook_secret');
    }

    return c.json({ ok: true });
  });

  app.post('/api/admin/settings/test-tmdb', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { apiKey?: string };
    const apiKey = body.apiKey?.trim() || c.get('runtimeSettings').tmdbApiKey;
    if (!apiKey) {
      return c.json({ ok: false, error: '请先填写 TMDB API Key' }, 400);
    }

    const isBearer = apiKey.startsWith('eyJ') || apiKey.length > 64;
    const url = isBearer
      ? 'https://api.themoviedb.org/3/configuration'
      : `https://api.themoviedb.org/3/configuration?api_key=${encodeURIComponent(apiKey)}`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (isBearer) headers['Authorization'] = `Bearer ${apiKey}`;

    try {
      const res = await fetch(url, { headers });
      if (!res.ok) {
        return c.json({ ok: false, error: `TMDB 返回 HTTP ${res.status}，请检查 Key 是否正确` });
      }
      return c.json({ ok: true, message: 'TMDB 连接测试成功' });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message });
    }
  });

  // =========================================================
  // Storage Providers Management (D1 + Env + Folder Browser)
  // =========================================================

  app.get('/api/admin/storages', async (c) => {
    const db = c.get('db');
    const dbRows = await db.select().from(storageConfigs).orderBy(asc(storageConfigs.id));
    const dbIds = new Set(dbRows.map((r) => r.id));

    const items: Array<{
      id: string;
      name: string;
      type: string;
      authMode: string;
      accountHint?: string;
      source: 'db' | 'env';
      updatedAt?: string;
    }> = [];

    for (const row of dbRows) {
      let cfg: Partial<StorageConfigItem> = {};
      try {
        cfg = JSON.parse(row.configJson) as Partial<StorageConfigItem>;
      } catch {
        // ignore
      }
      const authMode =
        row.type === 'mock'
          ? 'mock'
          : cfg.serviceAccountEmail
            ? 'service_account'
            : 'oauth2';
      items.push({
        id: row.id,
        name: row.name,
        type: row.type,
        authMode,
        accountHint: cfg.serviceAccountEmail || (cfg.clientId ? `OAuth (${cfg.clientId.slice(0, 12)}...)` : undefined),
        source: 'db',
        updatedAt: row.updatedAt,
      });
    }

    for (const id of c.get('storageRegistry').listIds()) {
      if (dbIds.has(id)) continue;
      items.push({
        id,
        name: id,
        type: 'env',
        authMode: 'env',
        source: 'env',
      });
    }

    return c.json({ storages: items });
  });

  app.post('/api/admin/storages', async (c) => {
    const body = (await c.req.json()) as {
      id?: string;
      name?: string;
      type?: 'gdrive' | 'mock';
      serviceAccountJson?: string;
      serviceAccountEmail?: string;
      privateKey?: string;
      clientId?: string;
      clientSecret?: string;
      refreshToken?: string;
    };

    const id = (body.id || 'gdrive-main').trim();
    const type = body.type || 'gdrive';
    const name = (body.name || id).trim();

    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      return c.json({ error: '存储 ID 仅支持字母、数字、下划线和连字符' }, 400);
    }

    let cfg: StorageConfigItem;
    if (type === 'mock') {
      cfg = { id, type: 'mock' };
    } else if (body.serviceAccountJson) {
      let parsed: { client_email?: string; private_key?: string };
      try {
        parsed = JSON.parse(body.serviceAccountJson) as {
          client_email?: string;
          private_key?: string;
        };
      } catch {
        return c.json({ error: 'Service Account JSON 格式无效' }, 400);
      }
      if (!parsed.client_email || !parsed.private_key) {
        return c.json({ error: 'JSON 中缺少 client_email 或 private_key 字段' }, 400);
      }
      cfg = {
        id,
        type: 'gdrive',
        serviceAccountEmail: parsed.client_email.trim(),
        privateKey: parsed.private_key,
      };
    } else if (body.serviceAccountEmail && body.privateKey) {
      cfg = {
        id,
        type: 'gdrive',
        serviceAccountEmail: body.serviceAccountEmail.trim(),
        privateKey: body.privateKey,
      };
    } else if (body.clientId && body.clientSecret && body.refreshToken) {
      cfg = {
        id,
        type: 'gdrive',
        clientId: body.clientId.trim(),
        clientSecret: body.clientSecret.trim(),
        refreshToken: body.refreshToken.trim(),
      };
    } else {
      return c.json({ error: '请提供有效的 Service Account JSON 或 OAuth2 凭证' }, 400);
    }

    const db = c.get('db');
    const now = new Date().toISOString();
    const [existing] = await db
      .select()
      .from(storageConfigs)
      .where(eq(storageConfigs.id, id))
      .limit(1);

    if (existing) {
      await db
        .update(storageConfigs)
        .set({ name, type, configJson: JSON.stringify(cfg), updatedAt: now })
        .where(eq(storageConfigs.id, id));
    } else {
      await db.insert(storageConfigs).values({
        id,
        name,
        type,
        configJson: JSON.stringify(cfg),
        createdAt: now,
        updatedAt: now,
      });
    }

    // Clear cached token when credentials change
    await c.env.KV.delete(`gdrive:token:${id}`);

    // Register immediately on current request registry for optional inline test
    if (type === 'gdrive') {
      c.get('storageRegistry').register(new GoogleDriveProvider(id, cfg, { kv: c.env.KV }));
    } else {
      c.get('storageRegistry').register(new MockStorageProvider(id, c.env.KV));
    }

    return c.json({ ok: true, storage: { id, name, type } }, 201);
  });

  app.delete('/api/admin/storages/:id', async (c) => {
    const id = c.req.param('id');
    const db = c.get('db');
    const [existing] = await db
      .select()
      .from(storageConfigs)
      .where(eq(storageConfigs.id, id))
      .limit(1);
    if (!existing) return c.json({ error: 'Storage config not found in database' }, 404);

    await db.delete(storageConfigs).where(eq(storageConfigs.id, id));
    await c.env.KV.delete(`gdrive:token:${id}`);
    return c.json({ ok: true, deletedId: id });
  });

  app.post('/api/admin/storages/:id/test', async (c) => {
    const id = c.req.param('id');
    const provider = c.get('storageRegistry').get(id);
    if (!provider) return c.json({ ok: false, error: `未找到存储 '${id}'` }, 404);
    if (!provider.testConnection) return c.json({ ok: true, account: id });

    const result = await provider.testConnection();
    return c.json(result);
  });

  app.get('/api/admin/storages/:id/folders', async (c) => {
    const id = c.req.param('id');
    const parentId = c.req.query('parentId') || undefined;
    const provider = c.get('storageRegistry').get(id);
    if (!provider) return c.json({ error: `未找到存储 '${id}'` }, 404);
    if (!provider.listFolders) return c.json({ folders: [] });

    try {
      const folders = await provider.listFolders(parentId);
      return c.json({ folders });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  app.post('/api/admin/oauth/gdrive/start', async (c) => {
    const body = (await c.req.json()) as {
      storageId?: string;
      name?: string;
      clientId?: string;
      clientSecret?: string;
      returnTo?: string;
    };

    const clientId = body.clientId?.trim();
    const clientSecret = body.clientSecret?.trim();
    if (!clientId || !clientSecret) {
      return c.json({ error: 'clientId 和 clientSecret 不能为空' }, 400);
    }

    const storageId = (body.storageId || 'gdrive-main').trim();
    const name = (body.name || 'Google Drive').trim();
    const returnTo = body.returnTo?.startsWith('/') ? body.returnTo : '/setup?step=3';

    const state = generateToken();
    const pending: PendingOAuthState = {
      storageId,
      name,
      clientId,
      clientSecret,
      returnTo,
    };
    await c.env.KV.put(`oauth:gdrive:${state}`, JSON.stringify(pending), { expirationTtl: 600 });

    const origin = new URL(c.req.url).origin;
    const redirectUri = `${origin}/api/oauth/gdrive/callback`;

    const authUrl = new URL(GOOGLE_OAUTH_AUTH_URL);
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', DRIVE_READONLY_SCOPE);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);

    return c.json({ authUrl: authUrl.toString(), redirectUri });
  });

  // =========================================================
  // Users Management
  // =========================================================

  app.get('/api/admin/users', async (c) => {
    const db = c.get('db');
    const rows = await db.select().from(users).orderBy(asc(users.username));
    return c.json({
      users: rows.map((u) => ({
        id: u.id,
        username: u.username,
        isAdmin: u.isAdmin,
        allowedLibraryIds: u.allowedLibraryIds
          ? (JSON.parse(u.allowedLibraryIds) as string[])
          : null,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
      })),
    });
  });

  app.post('/api/admin/users', async (c) => {
    const body = (await c.req.json()) as {
      username?: string;
      password?: string;
      isAdmin?: boolean;
      allowedLibraryIds?: string[] | null;
    };

    const username = body.username?.trim();
    const password = body.password;
    if (!username || !password) {
      return c.json({ error: 'username and password are required' }, 400);
    }

    const db = c.get('db');
    const [existing] = await db.select().from(users).where(eq(users.username, username)).limit(1);
    if (existing) {
      return c.json({ error: `User '${username}' already exists` }, 409);
    }

    const { hash, salt } = await hashPassword(password);
    const now = new Date().toISOString();
    const id = generateId();
    const allowedJson =
      body.allowedLibraryIds === undefined || body.allowedLibraryIds === null
        ? null
        : JSON.stringify(body.allowedLibraryIds);

    await db.insert(users).values({
      id,
      username,
      passwordHash: hash,
      passwordSalt: salt,
      isAdmin: Boolean(body.isAdmin),
      allowedLibraryIds: allowedJson,
      createdAt: now,
      updatedAt: now,
    });

    return c.json(
      {
        user: {
          id,
          username,
          isAdmin: Boolean(body.isAdmin),
          allowedLibraryIds: body.allowedLibraryIds ?? null,
          createdAt: now,
        },
      },
      201,
    );
  });

  app.patch('/api/admin/users/:id', async (c) => {
    const userId = c.req.param('id');
    const body = (await c.req.json()) as {
      password?: string;
      isAdmin?: boolean;
      allowedLibraryIds?: string[] | null;
    };

    const db = c.get('db');
    const [existing] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!existing) {
      return c.json({ error: 'User not found' }, 404);
    }

    const patch: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };

    if (body.password !== undefined) {
      const { hash, salt } = await hashPassword(body.password);
      patch.passwordHash = hash;
      patch.passwordSalt = salt;
    }
    if (body.isAdmin !== undefined) {
      patch.isAdmin = Boolean(body.isAdmin);
    }
    if (body.allowedLibraryIds !== undefined) {
      patch.allowedLibraryIds =
        body.allowedLibraryIds === null ? null : JSON.stringify(body.allowedLibraryIds);
    }

    await db.update(users).set(patch).where(eq(users.id, userId));

    const [updated] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    return c.json({
      user: {
        id: updated!.id,
        username: updated!.username,
        isAdmin: updated!.isAdmin,
        allowedLibraryIds: updated!.allowedLibraryIds
          ? (JSON.parse(updated!.allowedLibraryIds) as string[])
          : null,
        updatedAt: updated!.updatedAt,
      },
    });
  });

  app.delete('/api/admin/users/:id', async (c) => {
    const userId = c.req.param('id');
    const db = c.get('db');
    const [existing] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!existing) {
      return c.json({ error: 'User not found' }, 404);
    }
    await db.delete(users).where(eq(users.id, userId));
    await deleteUserData(db, userId);
    return c.json({ ok: true, deletedId: userId });
  });

  // =========================================================
  // Libraries Management
  // =========================================================

  app.get('/api/admin/libraries', async (c) => {
    const db = c.get('db');
    const rows = await db
      .select()
      .from(libraries)
      .where(isNull(libraries.deletedAt))
      .orderBy(asc(libraries.name));
    return c.json({ libraries: rows.map(libraryJson) });
  });

  app.post('/api/admin/libraries', async (c) => {
    const body = (await c.req.json()) as {
      name?: string;
      collectionType?: LibraryRow['collectionType'];
      storageId?: string;
      rootFolderId?: string;
    };

    if (!body.name || !body.collectionType || !body.storageId) {
      return c.json({ error: 'name, collectionType, and storageId are required' }, 400);
    }
    if (!COLLECTION_TYPES.includes(body.collectionType)) {
      return c.json({ error: `collectionType must be one of ${COLLECTION_TYPES.join(', ')}` }, 400);
    }

    const db = c.get('db');
    const now = Date.now();
    const row = {
      id: generateCatalogId(),
      name: body.name.trim(),
      collectionType: body.collectionType,
      storageId: body.storageId.trim(),
      rootFolderId: (body.rootFolderId || 'root').trim(),
      createdAt: now,
      updatedAt: now,
    };

    await db.insert(libraries).values(row);
    return c.json({ library: libraryJson({ ...row, deletedAt: null }) }, 201);
  });

  app.delete('/api/admin/libraries/:id', async (c) => {
    const id = c.req.param('id');
    const db = c.get('db');
    const [existing] = await db
      .select()
      .from(libraries)
      .where(and(eq(libraries.id, id), isNull(libraries.deletedAt)))
      .limit(1);
    if (!existing) return c.json({ error: 'Library not found' }, 404);

    const catalog = c.get('catalog');
    const topLevel = await db
      .select({ id: mediaItems.id })
      .from(mediaItems)
      .where(
        and(eq(mediaItems.libraryId, id), isNull(mediaItems.parentId), isNull(mediaItems.deletedAt)),
      );
    for (const item of topLevel) await catalog.removeItem(item.id);
    const now = Date.now();
    await db.update(libraries).set({ deletedAt: now, updatedAt: now }).where(eq(libraries.id, id));
    return c.json({ ok: true, deletedId: id });
  });

  // =========================================================
  // Sync & Metadata Correction
  // =========================================================

  app.post('/api/admin/sync', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      storageId?: string;
      libraryId?: string;
      fullResync?: boolean;
    };
    const engine = c.get('syncEngine');
    const results = await engine.syncStorages({
      storageId: body.storageId,
      libraryId: body.libraryId,
      fullResync: body.fullResync,
    });
    return c.json({ ok: true, results });
  });

  app.get('/api/admin/sync/status', async (c) => {
    const db = c.get('db');
    const states = await db.select().from(syncState).orderBy(asc(syncState.storageId));
    return c.json({
      configuredStorages: c.get('storageRegistry').listIds(),
      states,
    });
  });

  app.patch('/api/admin/items/:id/tmdb', async (c) => {
    const itemId = c.req.param('id');
    const body = (await c.req.json()) as { tmdbId?: number };
    if (!body.tmdbId || !Number.isFinite(Number(body.tmdbId))) {
      return c.json({ error: 'Valid numeric tmdbId is required' }, 400);
    }

    const updated = await c.get('catalog').identifyItem(itemId, Number(body.tmdbId));
    if (!updated) return c.json({ error: 'Media item not found' }, 404);

    return c.json({ ok: true, item: updated });
  });

  // =========================================================
  // Built-in Plugins API
  // =========================================================

  app.get('/api/admin/plugins', async (c) => {
    const plugins = await c.get('plugins').listStates(c.get('db'));
    return c.json({ plugins });
  });

  app.patch('/api/admin/plugins/:id', async (c) => {
    const pluginId = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as {
      enabled?: boolean;
      config?: Record<string, unknown>;
    };
    const updated = await c.get('plugins').updateState(c.get('db'), pluginId, {
      enabled: body.enabled,
      config: body.config,
    });
    if (!updated) return c.json({ error: 'Plugin not found' }, 404);
    return c.json({ ok: true, plugin: updated });
  });

  app.post('/api/admin/plugins/:id/run', async (c) => {
    const pluginId = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { backfill?: boolean };
    const result = await c
      .get('plugins')
      .runPlugin(c.get('db'), c.get('tmdb'), pluginId, { backfill: body.backfill });
    if (!result) return c.json({ error: 'Plugin not found' }, 404);
    return c.json({ ok: true, result });
  });

  app.get('/api/admin/reports/playback', async (c) => {
    const db = c.get('db');
    const rows = await db
      .select()
      .from(playbackHistory)
      .where(isNull(playbackHistory.deletedAt))
      .orderBy(desc(playbackHistory.stoppedAt));
    const totalPlays = rows.length;
    const completedPlays = rows.filter((r) => r.isCompleted).length;
    const totalMinutes = Math.round(rows.reduce((s, r) => s + r.playedSeconds, 0) / 60);

    const byItem = new Map<string, { itemId: string; title: string; plays: number }>();
    for (const r of rows) {
      const cur = byItem.get(r.itemId) ?? { itemId: r.itemId, title: r.itemTitle, plays: 0 };
      cur.plays += 1;
      byItem.set(r.itemId, cur);
    }
    const topItems = Array.from(byItem.values())
      .sort((a, b) => b.plays - a.plays)
      .slice(0, 10);

    return c.json({
      totalPlays,
      completedPlays,
      totalMinutes,
      topItems,
      recent: rows.slice(0, 50).map((r) => ({ ...r, stoppedAt: toIso(r.stoppedAt) })),
    });
  });

  app.get('/api/admin/livetv/sources', async (c) => {
    const rows = await c
      .get('db')
      .select()
      .from(liveTvSources)
      .where(isNull(liveTvSources.deletedAt))
      .orderBy(asc(liveTvSources.name));
    return c.json({
      sources: rows.map((source) => ({
        ...source,
        lastSyncedAt: source.lastSyncedAt === null ? null : toIso(source.lastSyncedAt),
        createdAt: toIso(source.createdAt),
        updatedAt: toIso(source.updatedAt),
      })),
    });
  });

  app.post('/api/admin/livetv/sync', async (c) => {
    const results = await syncAllLiveTv(c.get('db'), c.get('fetchFn'));
    return c.json({ ok: true, results });
  });

  // =========================================================
  // Mock Storage Helper API (only when ENABLE_MOCK_STORAGE=true)
  // =========================================================

  app.get('/api/admin/mock/:storageId/files', async (c) => {
    if (c.env.ENABLE_MOCK_STORAGE !== 'true') {
      return c.json({ error: 'Mock storage admin API is disabled' }, 403);
    }
    const provider = c.get('storageRegistry').get(c.req.param('storageId'));
    if (!(provider instanceof MockStorageProvider)) {
      return c.json({ error: 'Target storage is not a MockStorageProvider' }, 404);
    }
    return c.json({ files: await provider.listAllFiles() });
  });

  app.post('/api/admin/mock/:storageId/files', async (c) => {
    if (c.env.ENABLE_MOCK_STORAGE !== 'true') {
      return c.json({ error: 'Mock storage admin API is disabled' }, 403);
    }
    const provider = c.get('storageRegistry').get(c.req.param('storageId'));
    if (!(provider instanceof MockStorageProvider)) {
      return c.json({ error: 'Target storage is not a MockStorageProvider' }, 404);
    }
    const body = (await c.req.json()) as {
      files?: Array<{
        remoteId: string;
        path: string;
        size?: number;
        mimeType?: string;
        content?: string;
        url?: string;
      }>;
    };
    const added = [];
    for (const f of body.files ?? []) {
      added.push(await provider.upsertFile(f));
    }
    return c.json({ ok: true, count: added.length, files: added }, 201);
  });

  app.delete('/api/admin/mock/:storageId/files', async (c) => {
    if (c.env.ENABLE_MOCK_STORAGE !== 'true') {
      return c.json({ error: 'Mock storage admin API is disabled' }, 403);
    }
    const provider = c.get('storageRegistry').get(c.req.param('storageId'));
    if (!(provider instanceof MockStorageProvider)) {
      return c.json({ error: 'Target storage is not a MockStorageProvider' }, 404);
    }
    const body = (await c.req.json()) as { remoteIds?: string[]; paths?: string[] };
    let removed = 0;
    for (const id of body.remoteIds ?? []) {
      if (await provider.deleteFile(id)) removed++;
    }
    for (const p of body.paths ?? []) {
      if (await provider.deleteFile(p)) removed++;
    }
    return c.json({ ok: true, removed });
  });

  return app;
}
