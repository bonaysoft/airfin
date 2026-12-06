import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/utils/crypto';
import { createTestEnv } from './helpers/test-env';

const T = '2026-11-01T08:00:00.000Z';

const JF_TABLES = [
  'jf_libraries',
  'jf_media_items',
  'jf_media_item_external_ids',
  'jf_media_files',
  'jf_media_subtitles',
  'jf_user_playback',
  'jf_user_preferences',
  'jf_custom_lists',
  'jf_custom_list_items',
  'jf_playback_history',
  'jf_plugins',
  'jf_live_tv_sources',
  'jf_live_tv_channels',
  'jf_live_tv_programs',
];

function columns(sqlite: DatabaseSync, table: string): string[] {
  return (sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
}

function count(sqlite: DatabaseSync, table: string): number {
  return (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function expectCurrentJfSchema(sqlite: DatabaseSync): void {
  for (const table of JF_TABLES) {
    expect(columns(sqlite, table), table).toEqual(expect.arrayContaining(['created_at', 'updated_at', 'deleted_at']));
    expect(count(sqlite, table), table).toBe(0);
  }
  expect(columns(sqlite, 'jf_media_items')).toEqual(
    expect.arrayContaining(['parent_id', 'root_id', 'index_number', 'details', 'added_at']),
  );
  expect(columns(sqlite, 'jf_media_items')).not.toEqual(
    expect.arrayContaining(['tmdb_id', 'series_id', 'season_id', 'date_added']),
  );
  expect(columns(sqlite, 'jf_media_files')).toEqual(expect.arrayContaining(['item_id', 'media_info']));
  expect(columns(sqlite, 'jf_user_playback')).toEqual(expect.arrayContaining(['favorited_at', 'text_position']));
  expect(columns(sqlite, 'jf_user_playback')).not.toContain('is_favorite');
  expect(columns(sqlite, 'jf_live_tv_sources')).toContain('is_enabled');
  expect(columns(sqlite, 'jf_live_tv_programs')).toEqual(expect.arrayContaining(['start_at', 'end_at']));
}

// Rows as the standalone server kept them in the `jf_` tables of migration 0008.
async function seedOldJfTables(): Promise<(sqlite: DatabaseSync) => void> {
  const { hash, salt } = await hashPassword('alice-pass');
  return (sqlite) => {
    const run = (sql: string, ...params: Array<string | number | null>) =>
      sqlite.prepare(sql).run(...params);
    run(
      'INSERT INTO users (id, username, password_hash, password_salt, is_admin, allowed_library_ids, created_at, updated_at) VALUES (?, ?, ?, ?, 1, NULL, ?, ?)',
      'u-alice', 'alice', hash, salt, T, T,
    );
    run(
      'INSERT INTO user_sessions (token, user_id, client, device_name, device_id, app_version, created_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      'legacy-token', 'u-alice', 'Infuse', 'iPhone', 'dev-1', '8.0', T, T,
    );
    run(
      'INSERT INTO jf_libraries (id, name, collection_type, storage_id, root_folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      'lib-movies', 'Movies', 'movies', 'mock-drive', 'Movies', T, T,
    );
    run(
      "INSERT INTO jf_media_items (id, library_id, parent_id, type, title, sort_title, tmdb_id, runtime_ticks, date_added, updated_at) VALUES (?, ?, ?, 'Movie', ?, ?, ?, ?, ?, ?)",
      'item-inception', 'lib-movies', 'lib-movies', 'Inception', 'inception', 27205, 88_800_000_000, T, T,
    );
    run(
      'INSERT INTO jf_media_files (id, media_item_id, storage_id, remote_id, remote_path, file_name, size, container, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      'file-inception', 'item-inception', 'mock-drive', 'm-inception', 'Inception (2010).mkv', 'Inception (2010).mkv', 4000, 'mkv', T, T,
    );
    run(
      'INSERT INTO jf_user_playback (user_id, item_id, position_ticks, is_played, is_favorite, play_count, last_played_at, updated_at) VALUES (?, ?, ?, 0, 1, 0, ?, ?)',
      'u-alice', 'item-inception', 18_000_000_000, T, T,
    );
    run(
      "INSERT INTO jf_custom_lists (id, kind, owner_user_id, name, created_at, updated_at) VALUES ('list-1', 'Playlist', 'u-alice', 'Alice list', ?, ?)",
      T, T,
    );
    run(
      "INSERT INTO jf_custom_list_items (id, list_id, item_id, position, added_at) VALUES ('entry-1', 'list-1', 'item-inception', 0, ?)",
      T,
    );
    run(
      "INSERT INTO jf_plugins (plugin_id, is_installed, is_enabled, config_json, created_at, updated_at) VALUES ('tmdb-boxsets', 1, 0, ?, ?, ?)",
      JSON.stringify({ minMovies: 5 }),
      T,
      T,
    );
  };
}

describe('Rewriting the jf_ tables in migration 0009', () => {
  it('applies every migration to an empty database and creates the current jf_ tables', () => {
    const { sqlite } = createTestEnv();

    expectCurrentJfSchema(sqlite);
  });

  it('replaces jf_ tables that held rows, and keeps the app tables', async () => {
    const { sqlite } = createTestEnv({
      seedBefore: { migration: '0009_jf_catalog_rewrite', seed: await seedOldJfTables() },
    });

    expectCurrentJfSchema(sqlite);
    expect(sqlite.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
    expect(sqlite.prepare('SELECT token, user_id FROM user_sessions').all()).toEqual([
      { token: 'legacy-token', user_id: 'u-alice' },
    ]);
  });
});
