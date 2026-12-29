import { describe, expect, it } from 'vitest';
import type { JellyfinDeps } from '../src/context';
import { createHost } from './helpers/host';

interface Source {
  Path: string;
  MediaStreams: Array<{ Type: string; Path?: string }>;
}

async function setup(displayPath?: JellyfinDeps['displayPath']) {
  const host = await createHost({ basePath: '', displayPath });
  await host.addLibrary('lib-series', 'tvshows');
  const series = { provider: 'tmdb-tv', externalId: '1396' };
  const show = await host.catalog.findOrCreateItem(
    { type: 'Series', ...series },
    { libraryId: 'lib-series', card: { title: 'Show' } },
  );
  const season = await host.catalog.findOrCreateItem(
    { type: 'Season', series, seasonNumber: 1 },
    { libraryId: 'lib-series', parentId: show.id, card: { title: 'Season 1' } },
  );
  const episode = await host.catalog.findOrCreateItem(
    { type: 'Episode', series, seasonNumber: 1, episodeNumber: 1 },
    { libraryId: 'lib-series', parentId: season.id, card: { title: 'Pilot' } },
  );
  for (const name of ['Show - S01E01.mkv', 'Show - S01E01.en.srt']) {
    await host.catalog.addFile(episode.id, {
      storageId: 'host-drive',
      remoteId: name,
      path: `id:42/${name}`,
      name,
      size: 10,
    });
  }
  const read = async (path: string) => (await (await host.authed(path)).json()) as any;
  return {
    playbackInfo: async () => (await read(`/Items/${episode.id}/PlaybackInfo`)).MediaSources as Source[],
    item: async () => (await read(`/Items/${episode.id}`)).MediaSources as Source[],
    episodes: async () => (await read(`/Shows/${show.id}/Episodes`)).Items[0].MediaSources as Source[],
  };
}

function pathsOf(sources: Source[]) {
  return sources.flatMap((source) => [
    source.Path,
    ...source.MediaStreams.filter((stream) => stream.Type === 'Subtitle').map((stream) => stream.Path),
  ]);
}

describe('the path a client is shown', () => {
  it('is the one the host gives, wherever media sources are listed', async () => {
    const host = await setup(async ({ storageId, path }) => `/${storageId}/${path.replace('id:42/', '')}`);
    const shown = ['/host-drive/Show - S01E01.mkv', '/host-drive/Show - S01E01.en.srt'];

    expect(pathsOf(await host.playbackInfo())).toEqual(shown);
    expect(pathsOf(await host.item())).toEqual(shown);
    expect(pathsOf(await host.episodes())).toEqual(shown);
  });

  it('is the stored path when the host gives none', async () => {
    const host = await setup();

    expect(pathsOf(await host.playbackInfo())).toEqual(['/id:42/Show - S01E01.mkv', '/id:42/Show - S01E01.en.srt']);
  });
});
