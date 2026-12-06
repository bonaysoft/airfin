import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as liveTvSchema from '../src/livetv/schema';
import * as schema from '../src/schema';
import { HOST_USER, createHost, wireUserId } from './helpers/host';

const USER = wireUserId(HOST_USER.id);

const tableNames = (module: Record<string, unknown>) =>
  Object.values(module)
    .filter((value) => is(value, SQLiteTable))
    .map((table) => getTableConfig(table as SQLiteTable).name);

const databaseTables = (host: Awaited<ReturnType<typeof createHost>>) =>
  (
    host.sqlite.prepare("select name from sqlite_master where type = 'table'").all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);

describe('live TV', () => {
  it('live-tv-1: a host without live TV has no live TV tables and works without them', async () => {
    expect(tableNames(schema).filter((name) => name.startsWith('jf_live_tv_'))).toEqual([]);
    expect(tableNames(liveTvSchema).sort()).toEqual([
      'jf_live_tv_channels',
      'jf_live_tv_programs',
      'jf_live_tv_sources',
    ]);

    const host = await createHost({ basePath: '/jellyfin' });
    expect(databaseTables(host).filter((name) => name.startsWith('jf_live_tv_'))).toEqual([]);

    await host.addLibrary('lib-movies', 'movies');
    const movie = await host.catalog.findOrCreateItem(
      { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
      { libraryId: 'lib-movies', card: { title: 'Inception', details: { posterPath: '/p.jpg' } } },
    );
    await host.catalog.addFile(movie.id, {
      storageId: 'host-drive',
      remoteId: 'inception',
      path: 'Movies/Inception.mkv',
      name: 'Inception.mkv',
      size: 1,
    });

    // Every address that would look at a channel when live TV is on.
    const ok = async (path: string, init?: RequestInit) => {
      const res = await host.authed(`/jellyfin${path}`, { redirect: 'manual', ...init });
      expect(res.status, path).toBeLessThan(400);
      return res;
    };
    const views = (await (await ok(`/Users/${USER}/Views`)).json()) as { Items: Array<{ Name: string }> };
    expect(views.Items.map((view) => view.Name)).toEqual(['lib-movies']);
    await ok(`/Users/${USER}/Items?Recursive=true`);
    await ok(`/Users/${USER}/Items/${movie.id}`);
    await ok('/Items/Filters');
    await ok(`/Items/${movie.id}/PlaybackInfo`, { method: 'POST' });
    await ok(`/Videos/${movie.id}/stream.mkv?static=true`);
    await ok(`/Items/${movie.id}/Images/Primary`);
    await ok(`/Users/${USER}/FavoriteItems/${movie.id}`, { method: 'POST' });
    await ok(`/Users/${USER}/Items?Recursive=true&Filters=IsFavorite`);

    // An id nothing knows is not found, without a channel lookup failing first.
    for (const path of [
      `/Users/${USER}/Items/unknown-id`,
      '/Items/unknown-id/Images/Primary',
      '/Videos/unknown-id/stream.mkv?static=true',
    ]) {
      expect((await host.authed(`/jellyfin${path}`)).status, path).toBe(404);
    }
    expect(
      (await host.authed('/jellyfin/Items/unknown-id/PlaybackInfo', { method: 'POST' })).status,
    ).toBe(404);

    for (const path of ['/LiveTv/Channels', '/LiveTv/Programs', '/LiveTv/Info', '/LiveTv/GuideInfo']) {
      expect((await host.authed(`/jellyfin${path}`)).status, path).toBe(404);
    }
  });

  it('live-tv-2: a host with live TV serves its channels', async () => {
    const host = await createHost({ basePath: '/jellyfin', liveTv: true });
    expect(databaseTables(host).filter((name) => name.startsWith('jf_live_tv_')).sort()).toEqual([
      'jf_live_tv_channels',
      'jf_live_tv_programs',
      'jf_live_tv_sources',
    ]);

    const now = Date.now();
    await host.db.insert(liveTvSchema.liveTvSources).values({
      id: 'source-1',
      kind: 'm3u',
      name: 'IPTV',
      url: 'https://iptv.example.test/list.m3u',
      createdAt: now,
      updatedAt: now,
    });
    await host.db.insert(liveTvSchema.liveTvChannels).values({
      id: 'channel-1',
      sourceId: 'source-1',
      name: 'News 24',
      streamUrl: 'https://iptv.example.test/news.m3u8',
      createdAt: now,
      updatedAt: now,
    });

    const res = await host.authed('/jellyfin/LiveTv/Channels');
    expect(res.status).toBe(200);
    const channels = (await res.json()) as { Items: Array<{ Name: string }> };
    expect(channels.Items.map((channel) => channel.Name)).toEqual(['News 24']);

    const views = (await (await host.authed(`/jellyfin/Users/${USER}/Views`)).json()) as {
      Items: Array<{ Name: string }>;
    };
    expect(views.Items.map((view) => view.Name)).toContain('Live TV');
  });
});
