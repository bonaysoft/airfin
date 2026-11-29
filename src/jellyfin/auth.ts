import { eq } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { apiKeys, userSessions, users, type UserRow } from '../db';
import type { AppContext, JellyfinClientInfo } from '../types/context';
import { timingSafeEqual } from '../utils/crypto';

export function parseMediaBrowserHeader(header: string | undefined): JellyfinClientInfo {
  if (!header) return {};
  const info: JellyfinClientInfo = {};
  const regex = /(\w+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(header)) !== null) {
    const key = match[1]?.toLowerCase();
    const val = match[2] ?? match[3] ?? '';
    if (key === 'token') info.token = val;
    else if (key === 'client') info.client = val;
    else if (key === 'device') info.device = val;
    else if (key === 'deviceid') info.deviceId = val;
    else if (key === 'version') info.version = val;
  }
  return info;
}

export function extractJellyfinAuth(c: Context<AppContext>): {
  token?: string;
  clientInfo: JellyfinClientInfo;
} {
  const authHeader =
    c.req.header('Authorization') ?? c.req.header('X-Emby-Authorization') ?? undefined;
  const clientInfo = parseMediaBrowserHeader(authHeader);

  let token =
    clientInfo.token ||
    c.req.header('X-Emby-Token') ||
    c.req.header('X-MediaBrowser-Token') ||
    c.req.query('api_key') ||
    c.req.query('ApiKey') ||
    undefined;

  // Also allow plain "Bearer <token>" if sent by some clients
  if (!token && authHeader?.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7).trim();
  }

  return { token, clientInfo };
}

export const requireJellyfinAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const { token, clientInfo } = extractJellyfinAuth(c);
  c.set('clientInfo', clientInfo);

  if (!token) {
    return c.json({ error: 'Missing Jellyfin authentication token' }, 401);
  }

  const db = c.get('db');
  const rows = await db
    .select({
      session: userSessions,
      user: users,
    })
    .from(userSessions)
    .innerJoin(users, eq(userSessions.userId, users.id))
    .where(eq(userSessions.token, token))
    .limit(1);

  const hit = rows[0];
  if (hit) {
    c.set('currentUser', hit.user);
    c.set('authToken', token);
    await next();
    return;
  }

  // Fallback: check Dashboard-issued API Keys
  const [keyRow] = await db.select().from(apiKeys).where(eq(apiKeys.token, token)).limit(1);
  if (keyRow) {
    const [adminUser] = await db.select().from(users).where(eq(users.isAdmin, true)).limit(1);
    const actingUser: UserRow = adminUser ?? {
      id: 'api-key-admin',
      username: keyRow.appName,
      passwordHash: '',
      passwordSalt: '',
      isAdmin: true,
      allowedLibraryIds: null,
      createdAt: keyRow.createdAt,
      updatedAt: keyRow.createdAt,
    };
    c.set('currentUser', actingUser);
    c.set('authToken', token);
    await next();
    return;
  }

  return c.json({ error: 'Invalid or expired token' }, 401);
};

export const requireJellyfinOrAdminAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const { token, clientInfo } = extractJellyfinAuth(c);
  c.set('clientInfo', clientInfo);

  if (token && c.env.ADMIN_TOKEN && timingSafeEqual(token, c.env.ADMIN_TOKEN)) {
    c.set('authToken', token);
    await next();
    return;
  }

  return requireJellyfinAuth(c, next);
};

export function getAllowedLibraryIds(user: UserRow): string[] | null {
  if (!user.allowedLibraryIds) return null;
  try {
    const parsed = JSON.parse(user.allowedLibraryIds);
    return Array.isArray(parsed) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

export function canAccessLibrary(user: UserRow, libraryId: string): boolean {
  const allowed = getAllowedLibraryIds(user);
  if (allowed === null) return true;
  return allowed.includes(libraryId);
}

export function resolveTargetUserId(
  currentUser: UserRow,
  requestedUserId?: string,
): string | null {
  if (!requestedUserId || requestedUserId.toLowerCase() === 'me') {
    return currentUser.id;
  }
  if (requestedUserId === currentUser.id || currentUser.isAdmin) {
    return requestedUserId;
  }
  return null;
}
