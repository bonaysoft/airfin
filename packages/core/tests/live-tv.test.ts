import { eq } from 'drizzle-orm';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as liveTvSchema from '../src/livetv/schema';
import { syncAllLiveTv, syncLiveTvSource } from '../src/livetv/service';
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

  it('live-tv-3: re-syncing unchanged sources performs zero channel/program writes and diffs changes', async () => {
    const host = await createHost({ basePath: '/jellyfin', liveTv: true });
    const now = Date.now();
    const fmt = (ms: number) => {
      const d = new Date(ms);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
    };
    const p1Start = fmt(now - 1_800_000);
    const p1Stop = fmt(now + 1_800_000);
    const p2Start = fmt(now + 1_800_000);
    const p2Stop = fmt(now + 5_400_000);
    const p3Start = fmt(now + 5_400_000);
    const p3Stop = fmt(now + 9_000_000);

    await host.db.insert(liveTvSchema.liveTvSources).values([
      {
        id: 'm3u-1',
        kind: 'm3u',
        name: 'IPTV',
        url: 'https://iptv.example.test/list.m3u',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'xmltv-1',
        kind: 'xmltv',
        name: 'EPG',
        url: 'https://epg.example.test/guide.xml',
        createdAt: now,
        updatedAt: now,
      },
    ]);

    let m3uBody = `#EXTM3U
#EXTINF:-1 tvg-id="c1" tvg-chno="1" group-title="News",Channel One
https://iptv.example.test/c1.m3u8
#EXTINF:-1 tvg-id="c2" tvg-chno="2" group-title="Sports",Channel Two
https://iptv.example.test/c2.m3u8`;

    let xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <programme start="${p1Start}" stop="${p1Stop}" channel="c1">
    <title>Morning News</title>
  </programme>
  <programme start="${p2Start}" stop="${p2Stop}" channel="c1">
    <title>Afternoon Show</title>
  </programme>
</tv>`;

    const fetchFn: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('.m3u')) return new Response(m3uBody, { status: 200 });
      if (url.endsWith('.xml')) return new Response(xmlBody, { status: 200 });
      return new Response('not found', { status: 404 });
    };

    const [m3uSource] = await host.db
      .select()
      .from(liveTvSchema.liveTvSources)
      .where(eq(liveTvSchema.liveTvSources.id, 'm3u-1'));
    const [xmlSource] = await host.db
      .select()
      .from(liveTvSchema.liveTvSources)
      .where(eq(liveTvSchema.liveTvSources.id, 'xmltv-1'));

    // Initial sync populates channels and programs.
    await syncLiveTvSource(host.db, m3uSource!, fetchFn, { now });
    await syncLiveTvSource(host.db, xmlSource!, fetchFn, { now });

    const initialChannels = await host.db.select().from(liveTvSchema.liveTvChannels);
    const initialPrograms = await host.db.select().from(liveTvSchema.liveTvPrograms);
    expect(initialChannels).toHaveLength(2);
    expect(initialPrograms).toHaveLength(2);

    // Track every write to channel and program tables via SQLite triggers.
    host.sqlite.exec(`
      CREATE TABLE _write_log (tbl TEXT, op TEXT);
      CREATE TRIGGER _ch_ins AFTER INSERT ON jf_live_tv_channels BEGIN INSERT INTO _write_log VALUES ('channels', 'insert'); END;
      CREATE TRIGGER _ch_upd AFTER UPDATE ON jf_live_tv_channels BEGIN INSERT INTO _write_log VALUES ('channels', 'update'); END;
      CREATE TRIGGER _ch_del AFTER DELETE ON jf_live_tv_channels BEGIN INSERT INTO _write_log VALUES ('channels', 'delete'); END;
      CREATE TRIGGER _pr_ins AFTER INSERT ON jf_live_tv_programs BEGIN INSERT INTO _write_log VALUES ('programs', 'insert'); END;
      CREATE TRIGGER _pr_upd AFTER UPDATE ON jf_live_tv_programs BEGIN INSERT INTO _write_log VALUES ('programs', 'update'); END;
      CREATE TRIGGER _pr_del AFTER DELETE ON jf_live_tv_programs BEGIN INSERT INTO _write_log VALUES ('programs', 'delete'); END;
    `);
    const readWriteLog = () =>
      host.sqlite.prepare('SELECT tbl, op FROM _write_log').all() as Array<{
        tbl: string;
        op: string;
      }>;
    const clearWriteLog = () => host.sqlite.exec('DELETE FROM _write_log');

    // Re-sync unchanged feeds: zero writes, stable IDs.
    await syncLiveTvSource(host.db, m3uSource!, fetchFn, { now: now + 60_000 });
    await syncLiveTvSource(host.db, xmlSource!, fetchFn, { now: now + 60_000 });
    expect(readWriteLog()).toEqual([]);

    const afterUnchangedChannels = await host.db.select().from(liveTvSchema.liveTvChannels);
    expect(afterUnchangedChannels.map((c) => c.id)).toEqual(initialChannels.map((c) => c.id));

    // Modify feeds: keep c1 unchanged, rename c2 -> removed, add c3; keep prog1, edit prog2, add prog3.
    clearWriteLog();
    m3uBody = `#EXTM3U
#EXTINF:-1 tvg-id="c1" tvg-chno="1" group-title="News",Channel One
https://iptv.example.test/c1.m3u8
#EXTINF:-1 tvg-id="c3" tvg-chno="3" group-title="Movies",Channel Three
https://iptv.example.test/c3.m3u8`;

    xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <programme start="${p1Start}" stop="${p1Stop}" channel="c1">
    <title>Morning News</title>
  </programme>
  <programme start="${p2Start}" stop="${p2Stop}" channel="c1">
    <title>Afternoon Show (Updated)</title>
  </programme>
  <programme start="${p3Start}" stop="${p3Stop}" channel="c1">
    <title>Evening News</title>
  </programme>
</tv>`;

    await syncLiveTvSource(host.db, m3uSource!, fetchFn, { now: now + 120_000 });
    await syncLiveTvSource(host.db, xmlSource!, fetchFn, { now: now + 120_000 });

    const ops = readWriteLog();
    expect(ops.filter((o) => o.tbl === 'channels')).toEqual([
      { tbl: 'channels', op: 'delete' },
      { tbl: 'channels', op: 'insert' },
    ]);
    expect(ops.filter((o) => o.tbl === 'programs')).toEqual([
      { tbl: 'programs', op: 'update' },
      { tbl: 'programs', op: 'insert' },
    ]);

    const c1Initial = initialChannels.find((c) => c.tvgId === 'c1')!;
    const c1After = (await host.db.select().from(liveTvSchema.liveTvChannels)).find(
      (c) => c.tvgId === 'c1',
    )!;
    expect(c1After.id).toBe(c1Initial.id);
  });

  it('live-tv-4: scheduled sync skips recently synced or failed sources while manual sync runs immediately', async () => {
    const host = await createHost({ basePath: '/jellyfin', liveTv: true });
    const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
    const SIX_HOURS = 6 * 3_600_000;

    await host.db.insert(liveTvSchema.liveTvSources).values([
      {
        id: 'm3u-ok',
        kind: 'm3u',
        name: 'OK',
        url: 'https://iptv.example.test/ok.m3u',
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: 'xmltv-fail',
        kind: 'xmltv',
        name: 'Broken',
        url: 'https://epg.example.test/fail.xml',
        createdAt: t0,
        updatedAt: t0,
      },
    ]);

    let fetchCount = 0;
    const fetchFn: typeof fetch = async (input) => {
      fetchCount++;
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('ok.m3u')) {
        return new Response('#EXTM3U\n#EXTINF:-1 tvg-id="c1",Ch1\nhttps://a.test/1.m3u8', {
          status: 200,
        });
      }
      return new Response('Internal Server Error', { status: 500 });
    };

    // First scheduled run: both sources are never synced, so both run.
    const r1 = await syncAllLiveTv(host.db, fetchFn, { minIntervalMs: SIX_HOURS, now: t0 });
    expect(fetchCount).toBe(2);
    expect(r1.every((r) => !r.skipped)).toBe(true);

    // 15 minutes later: scheduled run skips both the synced source and the recently failed source.
    const r2 = await syncAllLiveTv(host.db, fetchFn, {
      minIntervalMs: SIX_HOURS,
      now: t0 + 15 * 60_000,
    });
    expect(fetchCount).toBe(2);
    expect(r2.every((r) => r.skipped === true)).toBe(true);

    // Manual refresh (no minIntervalMs) runs immediately even within the interval.
    const r3 = await syncAllLiveTv(host.db, fetchFn, { now: t0 + 20 * 60_000 });
    expect(fetchCount).toBe(4);
    expect(r3.every((r) => !r.skipped)).toBe(true);

    // After minIntervalMs has elapsed since manual sync, scheduled run syncs again.
    const r4 = await syncAllLiveTv(host.db, fetchFn, {
      minIntervalMs: SIX_HOURS,
      now: t0 + 20 * 60_000 + SIX_HOURS,
    });
    expect(fetchCount).toBe(6);
    expect(r4.every((r) => !r.skipped)).toBe(true);
  });
});
