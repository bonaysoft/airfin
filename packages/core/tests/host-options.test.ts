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
        return Response.json({ results: [{ id: 27205 }] });
      },
    });

    expect(tmdb.isConfigured).toBe(true);
    expect(await tmdb.searchMovie('Inception', 2010)).toBe(27205);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://tmdb-proxy.test/3/search/movie');
    expect(url.searchParams.get('query')).toBe('Inception');
    expect(url.searchParams.has('api_key')).toBe(false);
    expect(calls[0]!.headers['Authorization']).toBeUndefined();
  });

  it('is not configured without a key or a base URL', async () => {
    const tmdb = new TmdbClient({ cache: new MemoryCache() });
    expect(tmdb.isConfigured).toBe(false);
    expect(await tmdb.searchMovie('Inception')).toBeNull();
  });
});

describe('a library that spans several storages', () => {
  it('keeps the storage a scanned file names, for its video and its subtitle', async () => {
    const host = await createHost({
      basePath: '/jellyfin',
      tmdbFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/search/movie')) return Response.json({ results: [{ id: 27205 }] });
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
    expect(subtitle).toMatchObject({ storageId: 'other-drive', remoteId: 'obj-2', mediaFileId: file!.id });
  });
});
