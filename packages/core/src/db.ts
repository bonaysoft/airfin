import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

// Any async drizzle SQLite database (such as drizzle-orm/d1) whose schema includes the
// tables exported from `./schema`. The core only uses the query builder, so the host's
// own schema typing does not matter here.
export type JellyfinDatabase = BaseSQLiteDatabase<'async', any, any>;

export const D1_IN_CHUNK_SIZE = 80;

export function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}
