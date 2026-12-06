import {
  extractJellyfinAuth,
  formatUserDto,
  heldItem,
  type JellyfinEnv,
  type JellyfinUser,
  requireJellyfinAuth,
  resolveTargetUserId,
  toJellyfinUserId,
  deleteUserData,
} from '@tftt/airfin-core';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { toJellyfinUser } from '../auth';
import { upsertSetting } from '../config/runtime';
import {
  apiKeys,
  mediaItems,
  syncState,
  userPlayback,
  userSessions,
  users,
  type AppDatabase,
  type UserRow,
} from '../db';
import { createServices, type ServiceOptions, type Services } from '../services';
import type { Env } from '../types/env';
import { generateId, generateToken, hashPassword, timingSafeEqual, verifyPassword } from '../utils/crypto';

type HostEnv = {
  Bindings: Env;
  Variables: JellyfinEnv['Variables'] & { services: Services };
};

// The ADMIN_TOKEN also works for the library refresh endpoints, so scripts can trigger scans.
const requireJellyfinOrAdminAuth: MiddlewareHandler<HostEnv> = async (c, next) => {
  const { token, clientInfo } = extractJellyfinAuth(c);
  c.set('clientInfo', clientInfo);

  if (token && c.env.ADMIN_TOKEN && timingSafeEqual(token, c.env.ADMIN_TOKEN)) {
    c.set('authToken', token);
    await next();
    return;
  }

  return requireJellyfinAuth(c as unknown as Context<JellyfinEnv>, next);
};

const requireAuth = requireJellyfinAuth as unknown as MiddlewareHandler<HostEnv>;

const requireAdminUser = (c: Context<HostEnv>): JellyfinUser | null => {
  const u = c.get('currentUser');
  return u && u.isAdmin ? u : null;
};

const resolveRequestUserId = (c: Context<HostEnv>): Promise<string | null> => {
  const currentUser = c.get('currentUser')!;
  const reqId =
    c.req.param('userId') || c.req.query('userId') || c.req.query('UserId') || currentUser.id;
  return resolveTargetUserId(c.get('auth'), currentUser, reqId);
};

// Jellyfin endpoints that belong to the standalone server rather than the core: its users,
// sessions, devices and API keys, library scans and server settings.
export function createJellyfinHostRoutes(options?: ServiceOptions): Hono<HostEnv> {
  const app = new Hono<HostEnv>();

  app.use('*', async (c, next) => {
    c.set('services', await createServices(c.env, options));
    await next();
  });

  // =========================================================
  // Native Jellyfin Library Refresh Endpoints
  // =========================================================

  app.post('/library/refresh', requireJellyfinOrAdminAuth, async (c) => {
    const engine = c.get('services').syncEngine;
    const results = await engine.syncStorages();
    return c.json({ ok: true, results });
  });

  app.post('/library/media/updated', requireJellyfinOrAdminAuth, async (c) => {
    const engine = c.get('services').syncEngine;
    const body = (await c.req.json().catch(() => ({}))) as {
      Updates?: Array<{ Path?: string; UpdateType?: string }>;
    };

    const storageIds = c.get('services').storageRegistry.listIds();
    const defaultStorageId = storageIds[0];

    if (body.Updates && body.Updates.length > 0 && defaultStorageId) {
      const outcomes = [];
      for (const upd of body.Updates) {
        if (!upd.Path) continue;
        const type = (upd.UpdateType ?? '').toLowerCase();
        if (type === 'deleted' || type === 'delete') {
          outcomes.push(
            await engine.handleEvent({
              type: 'media.delete',
              storageId: defaultStorageId,
              path: upd.Path,
            }),
          );
        } else {
          outcomes.push(
            await engine.handleEvent({
              type: 'media.upsert',
              storageId: defaultStorageId,
              path: upd.Path,
            }),
          );
        }
      }
      return c.json({ ok: true, outcomes });
    }

    const results = await engine.syncStorages();
    return c.json({ ok: true, results });
  });

  const handleChangePassword = async (c: Context<HostEnv>) => {
    const currentUser = c.get('currentUser')!;
    const targetId = await resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const body = (await c.req.json().catch(() => ({}))) as {
      CurrentPw?: string;
      NewPw?: string;
      ResetPassword?: boolean;
    };
    const newPw = body.NewPw ?? '';
    if (!newPw || newPw.length < 4) {
      return c.json({ error: 'New password must be at least 4 characters' }, 400);
    }

    const db = c.get('services').db;
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    // Non-admin (or user changing own password with CurrentPw provided) must verify current password
    if (!currentUser.isAdmin || body.CurrentPw !== undefined) {
      const ok = await verifyPassword(body.CurrentPw ?? '', targetUser.passwordHash, targetUser.passwordSalt);
      if (!ok) return c.json({ error: 'Current password is incorrect' }, 401);
    }

    const { hash, salt } = await hashPassword(newPw);
    await db
      .update(users)
      .set({
        passwordHash: hash,
        passwordSalt: salt,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.id, targetId));

    return c.body(null, 204);
  };

  app.post('/users/password', requireAuth, handleChangePassword);
  app.post('/users/:userId/password', requireAuth, handleChangePassword);

  // List all users (Dashboard -> Users)
  app.get('/users', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('services').db;
    const allUsers = await db.select().from(users).orderBy(asc(users.username));
    const serverId = c.get('server').id;
    return c.json(await Promise.all(allUsers.map((u) => formatUserDto(toJellyfinUser(u), serverId))));
  });

  // Create a new user (Dashboard -> Users -> Add)
  app.post('/users/new', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      Name?: string;
      name?: string;
      Password?: string;
      password?: string;
    };
    const username = (body.Name ?? body.name ?? '').trim();
    const password = body.Password ?? body.password ?? generateToken().slice(0, 12);
    if (!username) return c.json({ error: 'Name is required' }, 400);

    const db = c.get('services').db;
    const [existing] = await db.select().from(users).where(eq(users.username, username)).limit(1);
    if (existing) return c.json({ error: 'User already exists' }, 409);

    const now = new Date().toISOString();
    const { hash, salt } = await hashPassword(password);
    const newUser: UserRow = {
      id: generateId(),
      username,
      passwordHash: hash,
      passwordSalt: salt,
      isAdmin: false,
      allowedLibraryIds: null,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(users).values(newUser);
    return c.json(await formatUserDto(toJellyfinUser(newUser), c.get('server').id));
  });

  // Update user name (Dashboard -> Users -> Edit)
  app.post('/users/:userId', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const targetId = c.req.param('userId');
    if (!targetId) return c.json({ error: 'User not found' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { Name?: string };
    const db = c.get('services').db;
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    if (body.Name && body.Name.trim() && body.Name.trim() !== targetUser.username) {
      await db
        .update(users)
        .set({ username: body.Name.trim(), updatedAt: new Date().toISOString() })
        .where(eq(users.id, targetId));
    }
    return c.body(null, 204);
  });

  // Delete user (Dashboard -> Users -> Delete)
  app.delete('/users/:userId', requireAuth, async (c) => {
    const admin = requireAdminUser(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const targetId = c.req.param('userId');
    if (!targetId) return c.json({ error: 'User not found' }, 404);
    if (targetId === admin.id) {
      return c.json({ error: 'Cannot delete currently signed-in admin user' }, 400);
    }
    const db = c.get('services').db;
    await db.delete(users).where(eq(users.id, targetId));
    await deleteUserData(db, targetId);
    return c.body(null, 204);
  });

  // Update user policy: admin flag & library access (Dashboard -> Users -> Access)
  app.post('/users/:userId/policy', requireAuth, async (c) => {
    const admin = requireAdminUser(c);
    if (!admin) return c.json({ error: 'Forbidden' }, 403);
    const targetId = c.req.param('userId');
    if (!targetId) return c.json({ error: 'User not found' }, 404);

    const body = (await c.req.json().catch(() => ({}))) as {
      IsAdministrator?: boolean;
      EnableAllFolders?: boolean;
      EnabledFolders?: string[];
    };

    const db = c.get('services').db;
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const nextIsAdmin =
      typeof body.IsAdministrator === 'boolean'
        ? targetId === admin.id
          ? true
          : body.IsAdministrator
        : targetUser.isAdmin;

    let nextAllowedLibs = targetUser.allowedLibraryIds;
    if (typeof body.EnableAllFolders === 'boolean') {
      nextAllowedLibs = body.EnableAllFolders ? null : JSON.stringify(body.EnabledFolders ?? []);
    } else if (Array.isArray(body.EnabledFolders)) {
      nextAllowedLibs = JSON.stringify(body.EnabledFolders);
    }

    await db
      .update(users)
      .set({
        isAdmin: nextIsAdmin,
        allowedLibraryIds: nextAllowedLibs,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.id, targetId));

    return c.body(null, 204);
  });

  // List logged-in devices (Dashboard -> Devices)
  app.get('/devices', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('services').db;
    const rows = await db
      .select({ session: userSessions, user: users })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .orderBy(desc(userSessions.lastActiveAt));

    const items = rows.map(({ session, user }) => ({
      Id: session.deviceId,
      Name: session.deviceName,
      AppName: session.client,
      AppVersion: session.appVersion,
      LastUserId: user.id,
      LastUserName: user.username,
      DateLastActivity: session.lastActiveAt,
      Capabilities: { SupportsMediaControl: false, SupportsPersistentIdentifier: true },
    }));

    return c.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
    });
  });

  // Revoke a device session (Dashboard -> Devices -> Delete)
  app.delete('/devices', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const deviceId = c.req.query('id') || c.req.query('Id');
    if (!deviceId) return c.json({ error: 'Device id is required' }, 400);
    await c.get('services').db.delete(userSessions).where(eq(userSessions.deviceId, deviceId));
    return c.body(null, 204);
  });

  // Active sessions (Dashboard overview -> Devices)
  app.get('/sessions', requireAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    if (!currentUser.isAdmin) return c.json([]);
    const db = c.get('services').db;
    const rows = await db
      .select({ session: userSessions, user: users })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.userId, users.id))
      .orderBy(desc(userSessions.lastActiveAt))
      .limit(50);

    return c.json(
      await Promise.all(rows.map(async ({ session, user }) => ({
        Id: session.token.slice(0, 16),
        UserId: await toJellyfinUserId(user.id),
        UserName: user.username,
        Client: session.client,
        DeviceName: session.deviceName,
        DeviceId: session.deviceId,
        ApplicationVersion: session.appVersion,
        LastActivityDate: session.lastActiveAt,
        IsActive: true,
        SupportsRemoteControl: false,
      }))),
    );
  });

  const buildRefreshLibraryTask = async (db: AppDatabase) => {
    const states = await db.select().from(syncState);
    const isSyncing = states.some((s) => s.status === 'syncing');
    const hasError = states.some((s) => s.status === 'error');
    const latestSync = states
      .map((s) => s.lastSyncedAt)
      .filter((t): t is string => Boolean(t))
      .sort()
      .pop();

    return {
      Name: 'Scan Media Library',
      State: isSyncing ? 'Running' : 'Idle',
      CurrentProgressPercentage: isSyncing ? 50 : 0,
      Id: 'airfin-refresh-library',
      Key: 'RefreshLibrary',
      Category: 'Library',
      Description: 'Scans cloud storage changes and updates the Airfin media library.',
      IsHidden: false,
      Triggers: [{ Type: 'IntervalTrigger', IntervalTicks: 15 * 60 * 10_000_000 }],
      ...(latestSync
        ? {
            LastExecutionResult: {
              StartTimeUtc: latestSync,
              EndTimeUtc: latestSync,
              Status: hasError ? 'Failed' : 'Completed',
              Name: 'Scan Media Library',
              Key: 'RefreshLibrary',
              Id: 'airfin-refresh-library',
            },
          }
        : {}),
    };
  };

  app.get('/scheduledtasks', requireAuth, async (c) => {
    return c.json([await buildRefreshLibraryTask(c.get('services').db)]);
  });

  app.get('/scheduledtasks/:taskId', requireAuth, async (c) => {
    return c.json(await buildRefreshLibraryTask(c.get('services').db));
  });

  app.post('/scheduledtasks/running/:taskId', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const engine = c.get('services').syncEngine;
    await engine.syncStorages();
    return c.body(null, 204);
  });

  app.delete('/scheduledtasks/running/:taskId', requireAuth, (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    return c.body(null, 204);
  });

  app.get('/auth/keys', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const rows = await c.get('services').db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
    const items = rows.map((k) => ({
      AccessToken: k.token,
      AppName: k.appName,
      DateCreated: k.createdAt,
      DateLastActivity: k.createdAt,
      DeviceId: k.token.slice(0, 16),
      DeviceName: k.appName,
      IsActive: true,
    }));
    return c.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
    });
  });

  app.post('/auth/keys', requireAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { App?: string; app?: string };
    const appName = (c.req.query('app') || c.req.query('App') || body.App || body.app || '').trim();
    if (!appName) return c.json({ error: 'App name is required' }, 400);

    const token = generateId();
    const now = new Date().toISOString();
    await c.get('services').db.insert(apiKeys).values({
      token,
      appName,
      createdAt: now,
    });
    return c.body(null, 204);
  });

  const handleRevokeApiKey = async (c: Context<HostEnv>) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const key = c.req.param('key') || c.req.query('key') || c.req.query('Key');
    if (!key) return c.json({ error: 'API key is required' }, 400);
    await c.get('services').db.delete(apiKeys).where(eq(apiKeys.token, key));
    return c.body(null, 204);
  };

  app.delete('/auth/keys/:key', requireAuth, handleRevokeApiKey);
  app.delete('/auth/keys', requireAuth, handleRevokeApiKey);

  app.post('/system/configuration', requireAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    if (!currentUser.isAdmin) return c.json({ error: 'Admin privileges required' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      ServerName?: string;
      UICulture?: string;
    };
    const db = c.get('services').db;
    if (body.ServerName?.trim()) {
      await upsertSetting(db, 'server_name', body.ServerName.trim());
    }
    if (body.UICulture?.trim()) {
      await upsertSetting(db, 'tmdb_language', body.UICulture.trim());
    }
    return c.body(null, 204);
  });

  app.get('/system/activitylog/entries', requireAuth, async (c) => {
    if (!requireAdminUser(c)) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    }

    const db = c.get('services').db;
    const startIndex = Math.max(0, Number(c.req.query('startIndex') || c.req.query('StartIndex') || 0));
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || c.req.query('Limit') || 20)));
    const hasUserIdParam = (c.req.query('hasUserId') || c.req.query('HasUserId') || '').toLowerCase();

    interface ActivityEntry {
      Id: number;
      Name: string;
      ShortOverview?: string;
      Type: string;
      ItemId?: string;
      Date: string;
      UserId?: string;
      Severity: 'Information' | 'Warning' | 'Error';
    }

    const entries: ActivityEntry[] = [];

    // User activities: recent logins & playback
    if (hasUserIdParam !== 'false') {
      const recentSessions = await db
        .select({ session: userSessions, user: users })
        .from(userSessions)
        .innerJoin(users, eq(userSessions.userId, users.id))
        .orderBy(desc(userSessions.lastActiveAt))
        .limit(20);

      for (const { session, user } of recentSessions) {
        entries.push({
          Id: 0,
          Name: `${user.username} 已在 ${session.client} (${session.deviceName}) 登录`,
          Type: 'AuthenticationSucceeded',
          Date: session.lastActiveAt,
          UserId: user.id,
          Severity: 'Information',
        });
      }

      const recentPlaybacks = await db
        .select({ pb: userPlayback, user: users, item: mediaItems })
        .from(userPlayback)
        .innerJoin(users, eq(userPlayback.userId, users.id))
        .innerJoin(mediaItems, and(eq(userPlayback.itemId, mediaItems.id), heldItem))
        .where(isNull(userPlayback.deletedAt))
        .orderBy(desc(userPlayback.updatedAt))
        .limit(20);

      for (const { pb, user, item } of recentPlaybacks) {
        const action = pb.isPlayed ? '看完了' : pb.positionTicks > 0 ? '正在观看' : '收藏/更新了';
        entries.push({
          Id: 0,
          Name: `${user.username} ${action} ${item.title}`,
          Type: pb.isPlayed ? 'VideoPlaybackStopped' : 'VideoPlayback',
          ItemId: item.id,
          Date: new Date(pb.lastPlayedAt ?? pb.updatedAt).toISOString(),
          UserId: user.id,
          Severity: 'Information',
        });
      }
    }

    // System activities: cloud storage sync records
    if (hasUserIdParam !== 'true') {
      const states = await db.select().from(syncState);
      for (const s of states) {
        const date = s.lastSyncedAt ?? s.updatedAt;
        entries.push({
          Id: 0,
          Name:
            s.status === 'error'
              ? `网盘 ${s.storageId} 同步异常`
              : `网盘 ${s.storageId} 同步完成 (+${s.itemsAdded} / ~${s.itemsUpdated} / -${s.itemsDeleted})`,
          ShortOverview: s.lastError ?? undefined,
          Type: 'LibrarySync',
          Date: date,
          Severity: s.status === 'error' ? 'Error' : 'Information',
        });
      }
    }

    entries.sort((a, b) => b.Date.localeCompare(a.Date));
    const numbered = entries.map((e, idx) => ({ ...e, Id: idx + 1 }));
    const paged = numbered.slice(startIndex, startIndex + limit);

    return c.json({
      Items: paged,
      TotalRecordCount: numbered.length,
      StartIndex: startIndex,
    });
  });

  return app;
}
