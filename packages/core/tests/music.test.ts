import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { HOST_USER, createHost, wireUserId } from './helpers/host';

type Host = Awaited<ReturnType<typeof createHost>>;
type Item = Record<string, unknown> & { Id: string; Name: string };
type ItemList = { Items: Item[]; TotalRecordCount: number };

const USER = wireUserId(HOST_USER.id);
const COVER = 'https://coverartarchive.org/release-group/mb-discovery/front-500.jpg';

async function json<T>(host: Host, path: string, init?: RequestInit): Promise<T> {
  const res = await host.authed(`/jellyfin${path}`, init);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

// An album of two discs the host identified at MusicBrainz, filed track by track.
async function fileDiscovery(host: Host) {
  await host.addLibrary('lib-music', 'music');
  const { catalog } = host;
  const artist = await catalog.findOrCreateItem(
    { type: 'MusicArtist', provider: 'musicbrainz-artist', externalId: 'mb-daft-punk' },
    { libraryId: 'lib-music', card: { title: 'Daft Punk' } },
  );
  const album = await catalog.findOrCreateItem(
    { type: 'MusicAlbum', provider: 'musicbrainz-release-group', externalId: 'mb-discovery' },
    {
      parentId: artist.id,
      card: {
        title: 'Discovery',
        year: 2001,
        premiereDate: '2001-03-12',
        details: { genres: ['House'], creators: ['Daft Punk'], posterPath: COVER },
      },
    },
  );
  const tracks = [];
  for (const [disc, number, title] of [
    [2, 1, 'Veridis Quo'],
    [1, 2, 'Aerodynamic'],
    [1, 1, 'One More Time'],
  ] as const) {
    const track = await catalog.findOrCreateItem(
      { type: 'Audio', provider: 'musicbrainz-recording', externalId: `mb-${disc}-${number}` },
      {
        parentId: album.id,
        indexNumber: number,
        parentIndexNumber: disc,
        card: { title, runtimeTicks: 3_200_000_000, details: { creators: ['Daft Punk'] } },
      },
    );
    await catalog.addFile(track.id, {
      storageId: 'host-drive',
      remoteId: `discovery-${disc}-${number}`,
      path: `Music/Daft Punk/Discovery (2001)/${disc}-0${number} - ${title}.flac`,
      name: `${disc}-0${number} - ${title}.flac`,
      size: 30_000_000,
      mediaInfo: { audioCodec: 'flac', bitrate: 900_000, sampleRate: 44_100, channels: 2 },
    });
    tracks.push(track);
  }
  return { artist, album, tracks };
}

describe('a music client', () => {
  // The requests follow what Finamp sends: views, album artists, an artist's albums, an
  // album's tracks, then playback.
  it('music-1: browses from the library to the tracks of an album', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const { artist, album } = await fileDiscovery(host);

    const views = await json<ItemList>(host, `/Users/${USER}/Views`);
    expect(views.Items).toEqual([
      expect.objectContaining({ Id: 'lib-music', CollectionType: 'music', Type: 'CollectionFolder' }),
    ]);

    const artists = await json<ItemList>(
      host,
      `/Artists/AlbumArtists?ParentId=lib-music&UserId=${USER}&SortBy=SortName&Fields=ChildCount`,
    );
    expect(artists.Items).toEqual([
      expect.objectContaining({ Id: artist.id, Name: 'Daft Punk', Type: 'MusicArtist', IsFolder: true }),
    ]);
    expect((await json<Item>(host, '/Artists/Daft%20Punk')).Id).toBe(artist.id);

    const albums = await json<ItemList>(
      host,
      `/Users/${USER}/Items?AlbumArtistIds=${artist.id}&IncludeItemTypes=MusicAlbum&Recursive=true&SortBy=ProductionYear,PremiereDate,SortName`,
    );
    expect(albums.Items).toEqual([
      expect.objectContaining({
        Id: album.id,
        Name: 'Discovery',
        Type: 'MusicAlbum',
        ProductionYear: 2001,
        AlbumArtist: 'Daft Punk',
        AlbumArtists: [{ Name: 'Daft Punk', Id: artist.id }],
        Genres: ['House'],
        ImageTags: { Primary: 'front-500' },
      }),
    ]);
    // The same album through the library, as the albums tab lists it.
    const libraryAlbums = await json<ItemList>(
      host,
      `/Users/${USER}/Items?ParentId=lib-music&IncludeItemTypes=MusicAlbum&Recursive=true&SortBy=SortName`,
    );
    expect(libraryAlbums.Items.map((item) => item.Id)).toEqual([album.id]);
    const latest = await json<Item[]>(host, `/Users/${USER}/Items/Latest?ParentId=lib-music`);
    expect(latest.map((item) => item.Id)).toEqual([album.id]);

    const tracks = await json<ItemList>(
      host,
      `/Users/${USER}/Items?ParentId=${album.id}&IncludeItemTypes=Audio&SortBy=ParentIndexNumber,IndexNumber,SortName`,
    );
    expect(tracks.Items.map((t) => [t['ParentIndexNumber'], t['IndexNumber'], t.Name])).toEqual([
      [1, 1, 'One More Time'],
      [1, 2, 'Aerodynamic'],
      [2, 1, 'Veridis Quo'],
    ]);
    expect(tracks.Items[0]).toMatchObject({
      Type: 'Audio',
      MediaType: 'Audio',
      IsFolder: false,
      Album: 'Discovery',
      AlbumId: album.id,
      AlbumArtist: 'Daft Punk',
      AlbumArtists: [{ Name: 'Daft Punk', Id: artist.id }],
      Artists: ['Daft Punk'],
      AlbumPrimaryImageTag: 'front-500',
      RunTimeTicks: 3_200_000_000,
    });

    const songs = await json<ItemList>(
      host,
      `/Users/${USER}/Items?ParentId=lib-music&IncludeItemTypes=Audio&Recursive=true&SearchTerm=aero`,
    );
    expect(songs.Items.map((t) => t.Name)).toEqual(['Aerodynamic']);
    expect(await json(host, '/Items/Counts')).toMatchObject({ ArtistCount: 1, AlbumCount: 1, SongCount: 3 });
    const genres = await json<ItemList>(host, `/Genres?ParentId=lib-music&UserId=${USER}`);
    expect(genres.Items.map((g) => g.Name)).toEqual(['House']);
  });

  it('music-2: plays a track from storage and keeps the position', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const { tracks } = await fileDiscovery(host);
    const track = tracks[2]!;
    const target = 'https://cdn.example.test/host-drive/discovery-1-1';

    const info = await json<{
      MediaSources: Array<{ Container: string; DirectStreamUrl: string; MediaStreams: Array<Record<string, unknown>> }>;
    }>(host, `/Items/${track.id}/PlaybackInfo?userId=${USER}`, { method: 'POST' });
    const source = info.MediaSources[0]!;
    expect(source.Container).toBe('flac');
    expect(source.MediaStreams).toEqual([
      expect.objectContaining({ Type: 'Audio', Codec: 'flac', SampleRate: 44_100, Channels: 2 }),
    ]);
    expect(source.DirectStreamUrl).toMatch(new RegExp(`^/Audio/${track.id}/stream\\.flac\\?`));

    for (const address of [
      source.DirectStreamUrl,
      `/Audio/${track.id}/universal?UserId=${USER}&DeviceId=finamp&MaxStreamingBitrate=999999999&Container=flac,mp3`,
      `/Audio/${track.id}/stream?static=true`,
      `/Items/${track.id}/File`,
      `/Items/${track.id}/Download`,
    ]) {
      const res = await host.authed(`/jellyfin${address}`, { redirect: 'manual' });
      expect(res.status, address).toBe(302);
      expect(res.headers.get('Location'), address).toBe(target);
    }

    await host.authed('/jellyfin/Sessions/Playing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ItemId: track.id, PositionTicks: 0 }),
    });
    await host.authed('/jellyfin/Sessions/Playing/Progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ItemId: track.id, PositionTicks: 1_000_000_000 }),
    });
    const [state] = await host.db
      .select()
      .from(schema.userPlayback)
      .where(eq(schema.userPlayback.itemId, track.id));
    expect(state).toMatchObject({ userId: HOST_USER.id, positionTicks: 1_000_000_000, isPlayed: false });

    await host.authed('/jellyfin/Sessions/Playing/Stopped', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ItemId: track.id, PositionTicks: 3_190_000_000 }),
    });
    const detail = await json<Item>(host, `/Users/${USER}/Items/${track.id}`);
    expect(detail['UserData']).toMatchObject({ Played: true, PlayCount: 1 });
    expect(detail['ProviderIds']).toEqual({ MusicBrainzRecording: 'mb-1-1' });
  });

  it('music-3: serves an album cover from where the host stored it', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const { album, tracks } = await fileDiscovery(host);

    for (const id of [album.id, tracks[0]!.id]) {
      const res = await host.req(`/jellyfin/Items/${id}/Images/Primary?maxWidth=300`, {
        redirect: 'manual',
      });
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(COVER);
    }
  });
});
