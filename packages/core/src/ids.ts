import { v7 as uuidv7 } from 'uuid';

// A UUIDv7 in Jellyfin's "N" form (32 lowercase hex chars), which clients take as a Guid.
export function generateId(): string {
  return uuidv7().replace(/-/g, '');
}
