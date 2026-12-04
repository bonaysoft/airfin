import type { DatabaseSync } from 'node:sqlite';
import { toJellyfinUserId } from '@tftt/airfin-core';
import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/utils/crypto';
import { createTestEnv } from './helpers/test-env';

const T = '2026-11-01T08:00:00.000Z';

// Data as the standalone server stored it before the Jellyfin core tables moved to `jf_`.
async function seedLegacyData(): Promise<(sqlite: DatabaseSync) => void> {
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
      'INSERT INTO libraries (id, name, collection_type, storage_id, root_folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      'lib-movies', 'Movies', 'movies', 'mock-drive', 'Movies', T, T,
    );
    run(
      "INSERT INTO media_items (id, library_id, parent_id, type, title, sort_title, tmdb_id, runtime_ticks, date_added, updated_at) VALUES (?, ?, ?, 'Movie', ?, ?, ?, ?, ?, ?)",
      'item-inception', 'lib-movies', 'lib-movies', 'Inception', 'inception', 27205, 88_800_000_000, T, T,
    );
    run(
      'INSERT INTO media_files (id, media_item_id, storage_id, remote_id, remote_path, file_name, size, container, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      'file-inception', 'item-inception', 'mock-drive', 'm-inception', 'Inception (2010).mkv', 'Inception (2010).mkv', 4000, 'mkv', T, T,
    );
    run(
      'INSERT INTO user_playback (user_id, item_id, position_ticks, is_played, is_favorite, play_count, last_played_at, updated_at) VALUES (?, ?, ?, 0, 1, 0, ?, ?)',
      'u-alice', 'item-inception', 18_000_000_000, T, T,
    );
    run(
      "INSERT INTO custom_lists (id, kind, owner_user_id, name, created_at, updated_at) VALUES ('list-1', 'Playlist', 'u-alice', 'Alice list', ?, ?)",
      T, T,
    );
    run(
      "INSERT INTO custom_list_items (id, list_id, item_id, position, added_at) VALUES ('entry-1', 'list-1', 'item-inception', 0, ?)",
      T,
    );
    run(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ('plugin:tmdb-boxsets', ?, ?)",
      JSON.stringify({ installed: true, enabled: false, config: { minMovies: 5 } }),
      T,
    );
  };
}

describe('Moving the Jellyfin tables to the jf_ prefix', () => {
  it('keeps users, libraries, playback progress, playlists and plugin settings', async () => {
    const { req } = createTestEnv({
      seedBefore: { migration: '0008_jellyfin_core_tables', seed: await seedLegacyData() },
    });
    const auth = { 'X-Emby-Token': 'legacy-token' };

    // The session issued before the migration still signs the user in.
    const me = await req('/Users/Me', { headers: auth });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ Id: await toJellyfinUserId('u-alice'), Name: 'alice' });

    const login = await req('/Users/AuthenticateByName', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Username: 'alice', Pw: 'alice-pass' }),
    });
    expect(login.status).toBe(200);

    const views = (await (await req('/Users/u-alice/Views', { headers: auth })).json()) as {
      Items: Array<{ Id: string; Name: string }>;
    };
    expect(views.Items).toEqual(
      expect.arrayContaining([expect.objectContaining({ Id: 'lib-movies', Name: 'Movies' })]),
    );

    const resume = (await (await req('/Users/u-alice/Items/Resume', { headers: auth })).json()) as {
      Items: Array<{ Id: string; UserData: { PlaybackPositionTicks: number; IsFavorite: boolean } }>;
    };
    expect(resume.Items).toEqual([
      expect.objectContaining({
        Id: 'item-inception',
        UserData: expect.objectContaining({ PlaybackPositionTicks: 18_000_000_000, IsFavorite: true }),
      }),
    ]);

    const playlist = (await (
      await req('/Users/u-alice/Items?ParentId=list-1', { headers: auth })
    ).json()) as { Items: Array<{ Id: string; PlaylistItemId: string }> };
    expect(playlist.Items).toEqual([
      expect.objectContaining({ Id: 'item-inception', PlaylistItemId: 'entry-1' }),
    ]);

    const plugin = await req('/Plugins/tmdb-boxsets/Configuration', { headers: auth });
    expect(await plugin.json()).toMatchObject({ minMovies: 5 });
    const plugins = (await (await req('/Plugins', { headers: auth })).json()) as Array<{
      Id: string;
      Status: string;
    }>;
    expect(plugins.find((p) => p.Id === 'tmdb-boxsets')?.Status).toBe('Disabled');
  });
});
