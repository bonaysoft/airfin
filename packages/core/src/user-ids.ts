import type { AuthAdapter, JellyfinUser } from './context';

// Jellyfin clients take user ids as Guids: the official SDKs declare them as UUID, and the
// server writes them as 32 lowercase hex chars. Hosts may use any id, so the core shows each
// host id to clients as a Guid and maps the Guid a client sends back to the host id.

const HEX32 = /^[0-9a-f]{32}$/i;
const DASHED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The Guid in Jellyfin's "N" form when the value is a Guid in any notation, otherwise null.
export function parseGuid(value: string): string | null {
  if (HEX32.test(value) || DASHED.test(value)) return value.replace(/-/g, '').toLowerCase();
  return null;
}

// The id clients see for a host user. A Guid stays itself; any other id maps to the first
// 16 bytes of its SHA-256.
export async function toJellyfinUserId(hostId: string): Promise<string> {
  const guid = parseGuid(hostId);
  if (guid) return guid;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hostId));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

// The host id of the user a request addresses. No id or `me` is the current user. Another
// user may be addressed by an admin only; null means the request is forbidden. An unknown id
// from an admin comes back as sent, so the host's lookup reports it as not found.
export async function resolveTargetUserId(
  auth: AuthAdapter,
  currentUser: JellyfinUser,
  requestedUserId?: string,
): Promise<string | null> {
  if (!requestedUserId || requestedUserId.toLowerCase() === 'me') return currentUser.id;
  if (await addresses(currentUser.id, requestedUserId)) return currentUser.id;
  if (!currentUser.isAdmin) return null;
  for (const user of await auth.listUsers()) {
    if (await addresses(user.id, requestedUserId)) return user.id;
  }
  return requestedUserId;
}

async function addresses(hostId: string, requestedUserId: string): Promise<boolean> {
  if (hostId === requestedUserId) return true;
  const guid = parseGuid(requestedUserId);
  return guid !== null && guid === (await toJellyfinUserId(hostId));
}
