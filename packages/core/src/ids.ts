import { v7 as uuidv7 } from 'uuid';

// A UUIDv7 in Jellyfin's "N" form (32 lowercase hex chars), which clients take as a Guid.
export function generateId(): string {
  return uuidv7().replace(/-/g, '');
}

export function makeGenreId(name: string): string {
  return `genre-${encodeURIComponent(name.trim().toLowerCase())}`;
}

export function decodeGenreId(id: string): string | null {
  if (!id.startsWith('genre-')) return null;
  try {
    return decodeURIComponent(id.slice('genre-'.length));
  } catch {
    return null;
  }
}
