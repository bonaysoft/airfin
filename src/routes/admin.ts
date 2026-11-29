import { asc, eq } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import { libraries, syncState, users } from '../db';
import { MockStorageProvider } from '../storage/mock';
import type { AppContext } from '../types/context';
import { generateId, hashPassword, timingSafeEqual } from '../utils/crypto';

const requireAdminToken: MiddlewareHandler<AppContext> = async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (!expected) {
    return c.json({ error: 'ADMIN_TOKEN is not configured on the server' }, 500);
  }
  const auth = c.req.header('Authorization') ?? '';
  const token =
    c.req.header('X-Admin-Token') ??
    (auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '');

  if (!token || !timingSafeEqual(token, expected)) {
    return c.json({ error: 'Unauthorized admin request' }, 401);
  }
  await next();
};

export function createAdminRoutes(): Hono<AppContext> {
  const app = new Hono<AppContext>();
  app.use('/api/admin/*', requireAdminToken);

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
        allowedLibraryIds: u.allowedLibraryIds ? (JSON.parse(u.allowedLibraryIds) as string[]) : null,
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
    return c.json({ ok: true, deletedId: userId });
  });

  // =========================================================
  // Libraries Management
  // =========================================================

  app.get('/api/admin/libraries', async (c) => {
    const db = c.get('db');
    const rows = await db.select().from(libraries).orderBy(asc(libraries.name));
    return c.json({ libraries: rows });
  });

  app.post('/api/admin/libraries', async (c) => {
    const body = (await c.req.json()) as {
      name?: string;
      collectionType?: 'movies' | 'tvshows';
      storageId?: string;
      rootFolderId?: string;
    };

    if (!body.name || !body.collectionType || !body.storageId) {
      return c.json({ error: 'name, collectionType, and storageId are required' }, 400);
    }
    if (body.collectionType !== 'movies' && body.collectionType !== 'tvshows') {
      return c.json({ error: "collectionType must be 'movies' or 'tvshows'" }, 400);
    }

    const db = c.get('db');
    const now = new Date().toISOString();
    const id = generateId();
    const row = {
      id,
      name: body.name.trim(),
      collectionType: body.collectionType,
      storageId: body.storageId.trim(),
      rootFolderId: (body.rootFolderId || 'root').trim(),
      createdAt: now,
      updatedAt: now,
    };

    await db.insert(libraries).values(row);
    return c.json({ library: row }, 201);
  });

  app.delete('/api/admin/libraries/:id', async (c) => {
    const id = c.req.param('id');
    const db = c.get('db');
    const [existing] = await db.select().from(libraries).where(eq(libraries.id, id)).limit(1);
    if (!existing) return c.json({ error: 'Library not found' }, 404);

    await db.delete(libraries).where(eq(libraries.id, id));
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

    const engine = c.get('syncEngine');
    const updated = await engine.fixItemTmdb(itemId, Number(body.tmdbId));
    if (!updated) return c.json({ error: 'Media item not found' }, 404);

    return c.json({ ok: true, item: updated });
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
