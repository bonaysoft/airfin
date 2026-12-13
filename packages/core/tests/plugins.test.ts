import { describe, expect, it } from 'vitest';
import { BUILTIN_PLUGINS, PluginRegistry } from '../src/plugins/registry';
import { createHost } from './helpers/host';

type Host = Awaited<ReturnType<typeof createHost>>;

const BREAKING_BAD = { provider: 'tmdb-tv', externalId: '1396' };
const TICKS_PER_SECOND = 10_000_000;

// IntroDB, which holds the intro and outro of Breaking Bad S01E01.
function introDb(calls: string[]): typeof fetch {
  return async (input) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    if (
      url.origin === 'https://api.introdb.app' &&
      url.pathname === '/segments' &&
      url.searchParams.get('tmdb_id') === '1396' &&
      url.searchParams.get('season') === '1' &&
      url.searchParams.get('episode') === '1'
    ) {
      return Response.json({
        intro: { start_sec: 15, end_sec: 75 },
        outro: { start_sec: 3300, end_sec: 3480 },
      });
    }
    return new Response('not found', { status: 404 });
  };
}

async function filePilot(host: Host): Promise<string> {
  await host.addLibrary('lib-shows', 'tvshows');
  await host.catalog.findOrCreateItem(
    { type: 'Series', ...BREAKING_BAD },
    { libraryId: 'lib-shows', card: { title: 'Breaking Bad', year: 2008 } },
  );
  const pilot = await host.catalog.findOrCreateItem(
    { type: 'Episode', series: BREAKING_BAD, seasonNumber: 1, episodeNumber: 1 },
    { card: { title: 'Pilot' } },
  );
  await host.catalog.addFile(pilot.id, {
    storageId: 'host-drive',
    remoteId: 'bb-s01e01',
    path: 'Shows/Breaking Bad/S01E01.mkv',
    name: 'S01E01.mkv',
    size: 1000,
  });
  return pilot.id;
}

async function json<T>(host: Host, path: string): Promise<T> {
  const res = await host.authed(`/jellyfin${path}`);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

describe('which plugins a host runs', () => {
  it('plugins-1: answers every plugin request from the plugins the host hands over', async () => {
    const calls: string[] = [];
    const host = await createHost({
      basePath: '/jellyfin',
      plugins: ({ cache }) =>
        new PluginRegistry(
          BUILTIN_PLUGINS.map((p) =>
            p.id === 'intro-skipper' ? { ...p, defaultInstalled: true, defaultEnabled: true } : p,
          ),
          { cache, fetchFn: introDb(calls) },
        ),
    });
    const pilotId = await filePilot(host);

    const segments = await json<{ Items: Array<{ Type: string; StartTicks: number; EndTicks: number }> }>(
      host,
      `/MediaSegments/${pilotId}`,
    );
    expect(segments.Items.map(({ Type, StartTicks, EndTicks }) => ({ Type, StartTicks, EndTicks }))).toEqual([
      { Type: 'Intro', StartTicks: 15 * TICKS_PER_SECOND, EndTicks: 75 * TICKS_PER_SECOND },
      { Type: 'Outro', StartTicks: 3300 * TICKS_PER_SECOND, EndTicks: 3480 * TICKS_PER_SECOND },
    ]);
    expect(calls).toHaveLength(1);

    const installed = await json<Array<{ Id: string; Status: string }>>(host, '/Plugins');
    expect(installed).toContainEqual(expect.objectContaining({ Id: 'intro-skipper', Status: 'Active' }));
  });

  it('plugins-2: runs the built-in plugins with their defaults when the host hands over none', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const pilotId = await filePilot(host);

    const segments = await json<{ Items: unknown[] }>(host, `/MediaSegments/${pilotId}`);
    expect(segments.Items).toEqual([]);

    const installed = await json<Array<{ Id: string }>>(host, '/Plugins');
    expect(installed.map((p) => p.Id)).toEqual(
      BUILTIN_PLUGINS.filter((p) => p.defaultInstalled).map((p) => p.id),
    );
    expect(installed.map((p) => p.Id)).not.toContain('intro-skipper');
  });
});
