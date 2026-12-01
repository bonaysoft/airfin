import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

// Any async drizzle SQLite database (such as drizzle-orm/d1) whose schema includes the
// tables exported from `./schema`. The core only uses the query builder, so the host's
// own schema typing does not matter here.
export type JellyfinDatabase = BaseSQLiteDatabase<'async', any, any>;
