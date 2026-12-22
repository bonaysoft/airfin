import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JellyfinDeps } from '../src/context';
import type { PlayTarget } from '../src/storage';
import { createHost } from './helpers/host';

const proxyTarget: PlayTarget = {
  mode: 'proxy',
  url: 'https://drive.example.test/film.mkv?sig=1',
  headers: { Cookie: 'session=drive', Referer: 'https://drive.example.test/' },
};

type FetchPlayTarget = NonNullable<JellyfinDeps['fetchPlayTarget']>;

async function setup(options: {
  fetchPlayTarget?: FetchPlayTarget;
  playTarget?: (remoteId: string) => PlayTarget;
} = {}) {
  const host = await createHost({ basePath: '/jellyfin', ...options });
  await host.addLibrary('lib-movies', 'movies');
  const movie = await host.catalog.findOrCreateItem(
    { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
    { libraryId: 'lib-movies', card: { title: 'Film', year: 2020 } },
  );
  const file = await host.catalog.addFile(movie.id, {
    storageId: 'host-drive',
    remoteId: 'file-film',
    path: 'Movies/Film (2020)/Film (2020).mkv',
    name: 'Film (2020).mkv',
    size: 10,
  });
  const streamPath = `/jellyfin/Videos/${movie.id}/stream?static=true&mediaSourceId=${file.id}`;
  return { host, streamPath };
}

function stubGlobalFetch() {
  const stub = vi.fn(() => {
    throw new Error('globalThis.fetch must not be called');
  });
  vi.stubGlobal('fetch', stub);
  return stub;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetching a proxied play target', () => {
  it('A1: fetches a proxy target through the host function and returns its response headers', async () => {
    const fetchStub = stubGlobalFetch();
    const calls: Array<{ url: string; init: Parameters<FetchPlayTarget>[1] }> = [];
    const { host, streamPath } = await setup({
      playTarget: () => proxyTarget,
      fetchPlayTarget: async (url, init) => {
        calls.push({ url, init });
        return new Response('abcd', {
          status: 206,
          headers: {
            'Content-Range': 'bytes 0-3/10',
            'Content-Type': 'video/x-matroska',
            ETag: '"v1"',
            'Set-Cookie': 'x=1',
          },
        });
      },
    });

    const res = await host.authed(streamPath, {
      headers: { Range: 'bytes=0-3', 'If-Range': '"v1"' },
    });

    expect(res.status).toBe(206);
    expect(await res.text()).toBe('abcd');
    expect(res.headers.get('Content-Range')).toBe('bytes 0-3/10');
    expect(res.headers.get('Content-Type')).toBe('video/x-matroska');
    expect(res.headers.get('ETag')).toBe('"v1"');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://drive.example.test/film.mkv?sig=1');
    expect(calls[0]!.init.method).toBe('GET');
    expect(calls[0]!.init.headers.get('cookie')).toBe('session=drive');
    expect(calls[0]!.init.headers.get('referer')).toBe('https://drive.example.test/');
    expect(calls[0]!.init.headers.get('range')).toBe('bytes=0-3');
    expect(calls[0]!.init.headers.get('if-range')).toBe('"v1"');
  });

  it('A2: keeps the client credentials out of the headers sent to the drive', async () => {
    const fetchStub = stubGlobalFetch();
    const calls: Array<{ headers: Headers }> = [];
    const { host, streamPath } = await setup({
      playTarget: () => proxyTarget,
      fetchPlayTarget: async (_url, init) => {
        calls.push({ headers: init.headers });
        return new Response('abcd', { status: 206 });
      },
    });

    const res = await host.authed(streamPath, {
      headers: {
        Range: 'bytes=0-3',
        'If-Range': '"v1"',
        Cookie: 'client=1',
        Authorization: 'Bearer client-token',
      },
    });

    expect(res.status).toBe(206);
    expect(fetchStub).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.has('x-emby-token')).toBe(false);
    expect(calls[0]!.headers.has('authorization')).toBe(false);
    expect(calls[0]!.headers.get('cookie')).toBe('session=drive');
  });

  it('A3: fetches a proxy target for HEAD with the HEAD method and an empty body', async () => {
    const fetchStub = stubGlobalFetch();
    const calls: Array<{ init: Parameters<FetchPlayTarget>[1] }> = [];
    const { host, streamPath } = await setup({
      playTarget: () => proxyTarget,
      fetchPlayTarget: async (_url, init) => {
        calls.push({ init });
        return new Response(null, {
          status: 200,
          headers: { 'Content-Length': '10', 'Content-Type': 'video/x-matroska' },
        });
      },
    });

    const res = await host.authed(streamPath, { method: 'HEAD' });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Length')).toBe('10');
    expect(await res.text()).toBe('');
    expect(fetchStub).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBe('HEAD');
  });

  it('A4: aborts the signal passed to the host function when the client leaves', async () => {
    let received: AbortSignal | undefined;
    let settle!: (res: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      settle = resolve;
    });
    let markCalled!: () => void;
    const called = new Promise<void>((resolve) => {
      markCalled = resolve;
    });
    const { host, streamPath } = await setup({
      playTarget: () => proxyTarget,
      fetchPlayTarget: (_url, init) => {
        received = init.signal;
        markCalled();
        return pending;
      },
    });

    const controller = new AbortController();
    const request = host.authed(streamPath, { signal: controller.signal });
    await called;
    controller.abort();
    expect(received?.aborted).toBe(true);
    settle(new Response('abcd', { status: 206 }));
    const res = await request;
    expect(res.status).toBe(206);
  });

  it('A5: returns an empty 504 when the host function answers 504', async () => {
    const fetchStub = stubGlobalFetch();
    const { host, streamPath } = await setup({
      playTarget: () => proxyTarget,
      fetchPlayTarget: async () => new Response(null, { status: 504 }),
    });

    const res = await host.authed(streamPath);

    expect(res.status).toBe(504);
    expect(await res.text()).toBe('');
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('A6: redirects a redirect target without calling the host function', async () => {
    const fetchStub = stubGlobalFetch();
    const fetchPlayTarget = vi.fn<FetchPlayTarget>();
    const { host, streamPath } = await setup({
      playTarget: () => ({ mode: 'redirect', url: 'https://drive.example.test/redirect.mkv' }),
      fetchPlayTarget,
    });

    const res = await host.authed(streamPath, { redirect: 'manual' });

    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://drive.example.test/redirect.mkv');
    expect(fetchPlayTarget).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('A7: passes no headers when the proxy target carries none and the request has no range', async () => {
    const fetchStub = stubGlobalFetch();
    const calls: Array<{ headers: Headers }> = [];
    const { host, streamPath } = await setup({
      playTarget: () => ({ mode: 'proxy', url: 'https://drive.example.test/noauth.mkv' }),
      fetchPlayTarget: async (_url, init) => {
        calls.push({ headers: init.headers });
        return new Response('abcd', { status: 200 });
      },
    });

    const res = await host.authed(streamPath);

    expect(res.status).toBe(200);
    expect(fetchStub).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    const entries: string[] = [];
    calls[0]!.headers.forEach((value, key) => entries.push(`${key}: ${value}`));
    expect(entries).toEqual([]);
  });

  it('A8: falls back to globalThis.fetch looked up at request time', async () => {
    const { host, streamPath } = await setup({ playTarget: () => proxyTarget });
    const calls: Array<{ url: unknown; init: RequestInit | undefined }> = [];
    const stub = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response('abcd', { status: 206 });
    });
    vi.stubGlobal('fetch', stub);

    const res = await host.authed(streamPath, { headers: { Range: 'bytes=0-3' } });

    expect(res.status).toBe(206);
    expect(await res.text()).toBe('abcd');
    expect(stub).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://drive.example.test/film.mkv?sig=1');
    expect(typeof calls[0]!.url).toBe('string');
    expect(calls[0]!.init?.method).toBe('GET');
    const headers = new Headers(calls[0]!.init?.headers);
    expect(headers.get('cookie')).toBe('session=drive');
    expect(headers.get('referer')).toBe('https://drive.example.test/');
    expect(headers.get('range')).toBe('bytes=0-3');
    expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);
  });
});
