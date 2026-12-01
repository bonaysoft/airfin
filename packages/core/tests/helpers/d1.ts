import { DatabaseSync } from 'node:sqlite';

// A D1Database over an in-memory node:sqlite database, so drizzle-orm/d1 runs unchanged.
export function createSqliteD1(sqlite: DatabaseSync): D1Database {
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
