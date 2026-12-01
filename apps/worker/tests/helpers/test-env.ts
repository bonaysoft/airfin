import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../../src/app';
import { MockStorageProvider } from '../../src/storage/mock';
import { StorageRegistry } from '../../src/storage/registry';
import type { Env } from '../../src/types/env';

class MemoryKV {
  private readonly store = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  const makeStatement = (sql: string, boundValues: unknown[] = []): D1PreparedStatement => {
    const stmt = {
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        const prepared = sqlite.prepare(sql);
        const row = prepared.get(...(boundValues as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] ?? null) as T | null;
        return row as T;
      },
      async all<T = unknown>(): Promise<D1Result<T>> {
        const prepared = sqlite.prepare(sql);
        const rows = prepared.all(...(boundValues as never[])) as T[];
        return {
          results: rows,
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: rows.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
        const prepared = sqlite.prepare(sql);
        prepared.setReturnArrays(true);
        const rows = prepared.all(...(boundValues as never[])) as T[];
        if (rows.length === 0) return [];
        if (options?.columnNames) {
          const cols = prepared.columns().map((c) => c.name);
          return [cols as unknown as T, ...rows];
        }
        return rows;
      },
      async run(): Promise<D1Result> {
        const prepared = sqlite.prepare(sql);
        const info = prepared.run(...(boundValues as never[]));
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
            changed_db: Number(info.changes ?? 0) > 0,
            changes: Number(info.changes ?? 0),
          },
        };
      },
    };
    return stmt as unknown as D1PreparedStatement;
  };

  const d1 = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      for (const s of statements) {
        results.push((await s.all()) as D1Result<T>);
      }
      return results;
    },
    async exec(sql: string): Promise<D1ExecResult> {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
  };

  return d1 as unknown as D1Database;
}

export function createTestEnv(options?: {
  tmdbApiKey?: string;
  webhookSecret?: string;
  holyarrsSecret?: string;
  fetchFn?: typeof fetch;
  // Runs against the database right before the named migration is applied, to seed data in
  // the schema that existed before it.
  seedBefore?: { migration: string; seed: (sqlite: DatabaseSync) => void };
}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  // Apply all Drizzle migrations
  const migrationsDir = join(process.cwd(), 'drizzle');
  const sqlFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of sqlFiles) {
    if (options?.seedBefore && file === `${options.seedBefore.migration}.sql`) {
      options.seedBefore.seed(sqlite);
    }
    const content = readFileSync(join(migrationsDir, file), 'utf-8');
    const statements = content.split('--> statement-breakpoint');
    for (const stmt of statements) {
      const trimmed = stmt.trim();
      if (trimmed) sqlite.exec(trimmed);
    }
  }

  const db = createSqliteD1(sqlite);
  const kv = new MemoryKV() as unknown as KVNamespace;
  const mockStorage = new MockStorageProvider('mock-drive', kv);
  const registry = new StorageRegistry();
  registry.register(mockStorage);

  const env: Env = {
    DB: db,
    KV: kv,
    ADMIN_TOKEN: 'test-admin-token',
    SERVER_NAME: 'Airfin Test',
    SERVER_ID: 'airfin-test-id',
    TMDB_API_KEY: options?.tmdbApiKey,
    TMDB_LANGUAGE: 'zh-CN',
    WEBHOOK_SECRET: options?.webhookSecret,
    HOLYARRS_WEBHOOK_SECRET: options?.holyarrsSecret,
    STORAGE_CONFIG: JSON.stringify([{ id: 'mock-drive', type: 'mock' }]),
    ENABLE_MOCK_STORAGE: 'true',
  };

  const app = createApp({
    storageRegistry: registry,
    fetchFn: options?.fetchFn,
  });

  const req = (path: string, init?: RequestInit) => {
    const url = path.startsWith('http') ? path : `http://airfin.test${path}`;
    return app.fetch(new Request(url, init), env);
  };

  return { app, env, db, kv, mockStorage, registry, req, sqlite };
}
