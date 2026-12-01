import type { Context, MiddlewareHandler } from 'hono';
import type { JellyfinClientInfo, JellyfinEnv, JellyfinUser } from './context';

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

export function extractJellyfinAuth(c: Context): {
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

export const requireJellyfinAuth: MiddlewareHandler<JellyfinEnv> = async (c, next) => {
  const { token, clientInfo } = extractJellyfinAuth(c);
  c.set('clientInfo', clientInfo);

  if (!token) {
    return c.json({ error: 'Missing Jellyfin authentication token' }, 401);
  }

  const user = await c.get('auth').authenticateToken(token, clientInfo);
  if (!user) {
    return c.json({ error: 'Invalid or expired token' }, 401);
  }

  c.set('currentUser', user);
  c.set('authToken', token);
  await next();
};

export function canAccessLibrary(user: JellyfinUser, libraryId: string): boolean {
  if (user.allowedLibraryIds === null) return true;
  return user.allowedLibraryIds.includes(libraryId);
}

export function resolveTargetUserId(
  currentUser: JellyfinUser,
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
