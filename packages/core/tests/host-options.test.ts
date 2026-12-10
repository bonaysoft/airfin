import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../src/cache';
import { TmdbClient } from '../src/media/tmdb';
import * as schema from '../src/schema';
import { createHost } from './helpers/host';

describe('TMDB through a host proxy', () => {
  it('sends requests to the given base URL without credentials', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const tmdb = new TmdbClient({
      baseUrl: 'https://tmdb-proxy.test/3/',
      cache: new MemoryCache(),
      fetchFn: async (input, init) => {
        calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
        return Response.json({
          results: [
            { id: 27205, title: '盗梦空间', original_title: 'Inception', release_date: '2010-07-16' },
            { id: 1, original_title: 'Another Film', release_date: '' },
            { id: 2 },
          ],
        });
      },
    });

    expect(tmdb.isConfigured).toBe(true);
    const expected = [
      {
        id: 27205,
        names: [{ value: '盗梦空间', locale: 'zh-CN', primary: true }, { value: 'Inception' }],
        year: 2010,
        type: 'movie',
      },
      { id: 1, names: [{ value: 'Another Film' }], year: undefined, type: 'movie' },
    ];
    expect(await tmdb.searchMovie('Inception', 2010)).toEqual(expected);
    expect(await tmdb.searchMovie('Inception', 2010)).toEqual(expected);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://tmdb-proxy.test/3/search/movie');
    expect(url.searchParams.get('query')).toBe('Inception');
    expect(url.searchParams.get('year')).toBe('2010');
    expect(url.searchParams.has('api_key')).toBe(false);
    expect(calls[0]!.headers['Authorization']).toBeUndefined();
  });

  it('is not configured without a key or a base URL', async () => {
    const tmdb = new TmdbClient({ cache: new MemoryCache() });
    expect(tmdb.isConfigured).toBe(false);
    expect(await tmdb.searchMovie('Inception')).toEqual([]);
    expect(await tmdb.searchSeries('Severance')).toEqual([]);
  });

  it('maps series names and the first air date from the TV search endpoint', async () => {
    const calls: URL[] = [];
    const tmdb = new TmdbClient({
      baseUrl: 'https://tmdb-proxy.test/3',
      language: 'en-US',
      cache: new MemoryCache(),
      fetchFn: async (input) => {
        calls.push(new URL(String(input)));
        return Response.json({
          results: [
            { id: 1, name: 'Alternate Name', original_name: 'Original Name', first_air_date: '2022-02-18' },
            { id: 2 },
          ],
        });
      },
    });
    expect(await tmdb.searchSeries('Original Name', 2022)).toEqual([
      {
        id: 1,
        names: [{ value: 'Alternate Name', locale: 'en-US', primary: true }, { value: 'Original Name' }],
        year: 2022,
        type: 'series',
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.pathname).toBe('/3/search/tv');
    expect(calls[0]!.searchParams.get('first_air_date_year')).toBe('2022');
  });

  it.each<[string, typeof fetch]>([
    ['an unsuccessful HTTP response', async () => new Response(null, { status: 503 })],
    ['a network error', async () => {
      throw new TypeError('Network error');
    }],
  ])('returns no candidates after %s', async (_failure, fetchFn) => {
    const tmdb = new TmdbClient({ apiKey: 'test-key', cache: new MemoryCache(), fetchFn });
    expect(await tmdb.searchMovie('Inception')).toEqual([]);
    expect(await tmdb.searchSeries('Severance')).toEqual([]);
  });
});

describe('a library that spans several storages', () => {
  it('keeps the storage a scanned file names, for its video and its subtitle', async () => {
    const host = await createHost({
      basePath: '/jellyfin',
      tmdbFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/search/movie')) {
          return Response.json({ results: [{ id: 27205, title: 'Inception', release_date: '2010-07-16' }] });
        }
        if (path.endsWith('/movie/27205')) return Response.json({ id: 27205, title: 'Inception' });
        return Response.json({});
      },
    });
    await host.addLibrary('lib-movies', 'movies');
    const [library] = await host.db.select().from(schema.libraries);

    await host.catalog.upsertFile(library!, {
      storageId: 'other-drive',
      remoteId: 'obj-1',
      name: 'Inception (2010).mkv',
      path: 'Movies/Inception (2010).mkv',
      size: 10,
    });
    await host.catalog.upsertFile(library!, {
      storageId: 'other-drive',
      remoteId: 'obj-2',
      name: 'Inception (2010).zh.srt',
      path: 'Movies/Inception (2010).zh.srt',
      size: 1,
    });

    const [file] = await host.db.select().from(schema.mediaFiles);
    expect(file).toMatchObject({ storageId: 'other-drive', remoteId: 'obj-1' });
    const [subtitle] = await host.db.select().from(schema.mediaSubtitles);
    expect(subtitle).toMatchObject({ storageId: 'other-drive', remoteId: 'obj-2', fileId: file!.id });
  });

  it('files the subtitles a release keeps in a subfolder under their video', async () => {
    const host = await createHost({
      basePath: '/jellyfin',
      tmdbFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/search/movie')) {
          return Response.json({ results: [{ id: 329865, title: 'Arrival', release_date: '2016-09-01' }] });
        }
        if (path.endsWith('/movie/329865')) return Response.json({ id: 329865, title: 'Arrival' });
        return Response.json({});
      },
    });
    await host.addLibrary('lib-movies', 'movies');
    const [library] = await host.db.select().from(schema.libraries);

    await host.catalog.upsertFile(library!, {
      storageId: 'other-drive',
      remoteId: 'obj-1',
      name: 'Arrival (2016).mp4',
      path: 'movies/Arrival (2016)/Arrival (2016).mp4',
      size: 10,
    });
    for (const [remoteId, name] of [
      ['obj-2', 'English.srt'],
      ['obj-3', 'Simplified.chi.srt'],
    ] as const) {
      await host.catalog.upsertFile(library!, {
        storageId: 'other-drive',
        remoteId,
        name,
        path: `movies/Arrival (2016)/Subs/${name}`,
        size: 1,
      });
    }

    const [file] = await host.db.select().from(schema.mediaFiles);
    const subtitles = await host.db.select().from(schema.mediaSubtitles);
    expect(subtitles).toHaveLength(2);
    for (const subtitle of subtitles) expect(subtitle.fileId).toBe(file!.id);
    expect(subtitles.map((subtitle) => subtitle.displayTitle).sort()).toEqual(['English', '简体中文']);
  });
});
