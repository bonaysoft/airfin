import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { HOST_PASSWORD, HOST_TOKEN, HOST_USER, createHost, wireUserId } from './helpers/host';

const movieFile = {
  storageId: 'host-drive',
  remoteId: 'file-inception',
  path: 'Movies/Inception (2010)/Inception (2010).mkv',
  name: 'Inception (2010).mkv',
  size: 4_000_000_000,
};

async function ingestInception(host: Awaited<ReturnType<typeof createHost>>) {
  await host.addLibrary('lib-movies', 'movies');
  const movie = await host.catalog.findOrCreateItem(
    { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
    {
      libraryId: 'lib-movies',
      card: {
        title: 'Inception',
        year: 2010,
        details: {
          overview: 'A thief who steals corporate secrets through dreams.',
          posterPath: '/inception-poster.jpg',
          genres: ['Science Fiction'],
        },
      },
    },
  );
  await host.catalog.addFile(movie.id, movieFile);
  return movie;
}

describe('Jellyfin core mounted by a host', () => {
  it('serves the API under the injected base path', async () => {
    const host = await createHost({ basePath: '/jellyfin' });

    const res = await host.req('/jellyfin/System/Info/Public');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      Id: 'host-server-id',
      ServerName: 'Host Jellyfin',
      LocalAddress: 'http://host.test/jellyfin',
      StartupWizardCompleted: true,
    });

    // Paths match case-insensitively, and nothing is served outside the base path.
    expect((await host.req('/jellyfin/system/info/public')).status).toBe(200);
    expect((await host.req('/System/Info/Public')).status).toBe(404);
  });

  it('signs a client in through the injected AuthAdapter', async () => {
    const host = await createHost({ basePath: '/jellyfin' });

    const res = await host.req('/jellyfin/Users/AuthenticateByName', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Emby-Authorization':
          'MediaBrowser Client="Infuse", Device="iPhone", DeviceId="dev-1", Version="8.0"',
      },
      body: JSON.stringify({ Username: HOST_USER.name, Pw: HOST_PASSWORD }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      AccessToken: string;
      ServerId: string;
      User: { Id: string; Name: string };
    };
    expect(body.AccessToken).toBe(HOST_TOKEN);
    expect(body.ServerId).toBe('host-server-id');
    expect(body.User).toMatchObject({ Id: wireUserId(HOST_USER.id), Name: HOST_USER.name });

    const wrong = await host.req('/jellyfin/Users/AuthenticateByName', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Username: HOST_USER.name, Pw: 'wrong' }),
    });
    expect(wrong.status).toBe(401);

    const me = await host.authed('/jellyfin/Users/Me');
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ Id: wireUserId(HOST_USER.id), Name: HOST_USER.name });

    const anonymous = await host.req('/jellyfin/Users/Me', {
      headers: { 'X-Emby-Token': 'not-a-session' },
    });
    expect(anonymous.status).toBe(401);
  });

  // Jellyfin returns stream and subtitle URLs relative to the server address, which already
  // carries the base path, so clients join them as `${serverAddress}${url}`.
  it('returns Items and PlaybackInfo URLs relative to the server address', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const movie = await ingestInception(host);
    const [library] = await host.db.select().from(schema.libraries);
    await host.catalog.upsertFile(library!, {
      remoteId: 'file-inception-sub',
      name: 'Inception (2010).zh.srt',
      path: 'Movies/Inception (2010)/Inception (2010).zh.srt',
      size: 1024,
    });

    const itemRes = await host.authed(`/jellyfin/Users/${wireUserId(HOST_USER.id)}/Items/${movie.id}`);
    expect(itemRes.status).toBe(200);
    const item = (await itemRes.json()) as {
      MediaSources: Array<{
        DirectStreamUrl: string;
        MediaStreams: Array<{ Type: string; DeliveryUrl?: string }>;
      }>;
    };
    const source = item.MediaSources[0]!;
    expect(source.DirectStreamUrl).toMatch(new RegExp(`^/Videos/${movie.id}/stream\\.mkv\\?`));
    const subtitle = source.MediaStreams.find((s) => s.Type === 'Subtitle');
    expect(subtitle?.DeliveryUrl).toMatch(new RegExp(`^/Videos/${movie.id}/`));

    const infoRes = await host.authed(`/jellyfin/Items/${movie.id}/PlaybackInfo`, {
      method: 'POST',
    });
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as { MediaSources: typeof item.MediaSources };
    expect(info.MediaSources[0]!.DirectStreamUrl).toBe(source.DirectStreamUrl);
    expect(info.MediaSources[0]!.MediaStreams.find((s) => s.Type === 'Subtitle')?.DeliveryUrl).toBe(
      subtitle?.DeliveryUrl,
    );

    // The returned URLs resolve against the server address, as a client joins them.
    const subRes = await host.req(`/jellyfin${subtitle!.DeliveryUrl!}`);
    expect(subRes.status).toBe(200);
    expect(await subRes.text()).toContain('hello');
    const streamRes = await host.req(`/jellyfin${source.DirectStreamUrl}`, { redirect: 'manual' });
    expect(streamRes.status).toBe(302);
  });

  it('redirects playback to the play target of the injected StorageRegistry', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const movie = await ingestInception(host);

    const res = await host.authed(`/jellyfin/Videos/${movie.id}/stream.mkv?static=true`, {
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://cdn.example.test/host-drive/file-inception');
  });

  it('shows a movie and an episode written with known TMDB ids without scraping', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const movie = await ingestInception(host);
    await host.addLibrary('lib-shows', 'tvshows');
    const breakingBad = { provider: 'tmdb-tv', externalId: '1396' };
    await host.catalog.findOrCreateItem(
      { type: 'Series', ...breakingBad },
      { libraryId: 'lib-shows', card: { title: 'Breaking Bad', year: 2008 } },
    );
    const episode = await host.catalog.findOrCreateItem(
      { type: 'Episode', series: breakingBad, seasonNumber: 1, episodeNumber: 2 },
      { card: { title: 'Cat’s in the Bag...' } },
    );
    await host.catalog.addFile(episode.id, {
      storageId: 'host-drive',
      remoteId: 'file-bb-s01e02',
      path: 'Shows/Breaking Bad/Season 01/Breaking Bad S01E02.mkv',
      name: 'Breaking Bad S01E02.mkv',
      size: 1_000_000_000,
    });

    const res = await host.authed(
      `/jellyfin/Users/${wireUserId(HOST_USER.id)}/Items?Recursive=true&IncludeItemTypes=Movie,Series,Season,Episode`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      Items: Array<{
        Id: string;
        Name: string;
        Type: string;
        ProviderIds: Record<string, string>;
        IndexNumber?: number;
        ParentIndexNumber?: number;
        SeriesName?: string;
      }>;
    };
    const byType = (type: string) => body.Items.filter((i) => i.Type === type);
    expect(byType('Movie')).toEqual([
      expect.objectContaining({ Id: movie.id, Name: 'Inception', ProviderIds: { Tmdb: '27205' } }),
    ]);
    expect(byType('Series')).toEqual([
      expect.objectContaining({ Name: 'Breaking Bad', ProviderIds: { Tmdb: '1396' } }),
    ]);
    expect(byType('Season')).toEqual([expect.objectContaining({ Name: 'Season 1' })]);
    expect(byType('Episode')).toEqual([
      expect.objectContaining({ Id: episode.id, IndexNumber: 2, ParentIndexNumber: 1 }),
    ]);

    // Writing the same file again updates the item in place.
    const again = await ingestInception({ ...host, addLibrary: async () => {} });
    expect(again.id).toBe(movie.id);

    expect(host.tmdbCalls).toEqual([]);
  });

  it('keeps every table under the jf_ prefix', () => {
    const tables = Object.values(schema).filter((v: unknown) => is(v, SQLiteTable));
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      expect(getTableConfig(table as SQLiteTable).name).toMatch(/^jf_/);
    }
  });
});
