import type { AuthAdapter, JellyfinUser } from '@bonaysoft/airfin-core';
import { asc, eq } from 'drizzle-orm';
import { apiKeys, type AppDatabase, userSessions, users, type UserRow } from './db';
import { generateId, generateToken, verifyPassword } from './utils/crypto';

export function toJellyfinUser(user: UserRow): JellyfinUser {
  return {
    id: user.id,
    name: user.username,
    isAdmin: user.isAdmin,
    allowedLibraryIds: user.allowedLibraryIds
      ? (JSON.parse(user.allowedLibraryIds) as string[])
      : null,
  };
}

// Jellyfin sign-in for the standalone server: its own users, sessions and API keys.
export function createAuthAdapter(db: AppDatabase): AuthAdapter {
  return {
    async authenticateByName({ username, password, client }) {
      const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);
      if (!user || !(await verifyPassword(password, user.passwordHash, user.passwordSalt))) {
        return null;
      }

      const token = generateToken();
      const now = new Date().toISOString();
      await db.insert(userSessions).values({
        token,
        userId: user.id,
        client: client.client ?? 'Unknown',
        deviceName: client.device ?? 'Unknown',
        deviceId: client.deviceId ?? generateId(),
        appVersion: client.version ?? '1.0.0',
        createdAt: now,
        lastActiveAt: now,
      });
      return { user: toJellyfinUser(user), accessToken: token };
    },

    async authenticateToken(token) {
      const [hit] = await db
        .select({ user: users })
        .from(userSessions)
        .innerJoin(users, eq(userSessions.userId, users.id))
        .where(eq(userSessions.token, token))
        .limit(1);
      if (hit) return toJellyfinUser(hit.user);

      // Dashboard-issued API keys act as the first administrator
      const [keyRow] = await db.select().from(apiKeys).where(eq(apiKeys.token, token)).limit(1);
      if (!keyRow) return null;
      const [adminUser] = await db.select().from(users).where(eq(users.isAdmin, true)).limit(1);
      if (adminUser) return toJellyfinUser(adminUser);
      return { id: 'api-key-admin', name: keyRow.appName, isAdmin: true, allowedLibraryIds: null };
    },

    async getUser(userId) {
      const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      return user ? toJellyfinUser(user) : null;
    },

    async listUsers() {
      const rows = await db.select().from(users).orderBy(asc(users.username));
      return rows.map(toJellyfinUser);
    },

    async logout(token) {
      await db.delete(userSessions).where(eq(userSessions.token, token));
    },
  };
}
