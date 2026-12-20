import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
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

  it('music-3: serves a host-stored cover at the width the client asked for', async () => {
    const asked: Array<{ url: string; width: number }> = [];
    const host = await createHost({
      basePath: '/jellyfin',
      artworkUrl: (url, width) => {
        asked.push({ url, width });
        return `${url}?size=${width || 640}`;
      },
    });
    const { album, tracks } = await fileDiscovery(host);
    const genres = await json<ItemList>(
      host,
      `/MusicGenres?UserId=${USER}&Recursive=true&SortBy=SortName&ParentId=lib-music`,
    );
    const genreId = genres.Items[0]!.Id;

    for (const [path, width] of [
      [`/Items/${album.id}/Images/Primary?maxWidth=300`, 300],
      [`/Items/${tracks[0]!.id}/Images/Primary?maxWidth=300`, 300],
      [`/Items/${genreId}/Images/Primary?maxWidth=300`, 300],
      [`/Items/${album.id}/Images/Primary`, 0],
      [`/Items/${album.id}/Images/Primary?width=1200`, 1200],
      ['/Genres/House/Images/Primary?maxWidth=400', 400],
      ['/MusicGenres/House/Images/Primary', 0],
    ] as const) {
      asked.length = 0;
      const res = await host.req(`/jellyfin${path}`, { redirect: 'manual' });
      expect(res.status, path).toBe(302);
      expect(res.headers.get('Location'), path).toBe(`${COVER}?size=${width || 640}`);
      expect(asked, path).toEqual([{ url: COVER, width }]);
    }

    const relativeCover = await host.catalog.findOrCreateItem(
      { type: 'MusicAlbum', provider: 'musicbrainz-release-group', externalId: 'mb-relative-cover' },
      { libraryId: 'lib-music', card: { title: 'Relative Cover', details: { posterPath: '/discovery-cover.jpg' } } },
    );
    asked.length = 0;
    const tmdb = await host.req(`/jellyfin/Items/${relativeCover.id}/Images/Primary?maxWidth=300`, {
      redirect: 'manual',
    });
    expect(tmdb.status).toBe(302);
    expect(tmdb.headers.get('Location')).toBe('https://image.tmdb.org/t/p/w342/discovery-cover.jpg');
    expect(asked).toEqual([]);
  });
});

describe('music genres', () => {
  it('music-8: lists the music genres with a cover and opens one to its albums and tracks', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const { album, tracks } = await fileDiscovery(host);
    const house = { Name: 'House', Type: 'MusicGenre', ImageTags: { Primary: 'front-500' }, BackdropImageTags: [] };

    // MyGo Music's genres page, then a music library's genres as Jellyfin answers them.
    const musicGenres = await json<ItemList>(
      host,
      `/MusicGenres?UserId=${USER}&Recursive=true&SortBy=SortName&ParentId=lib-music`,
    );
    expect(musicGenres.Items).toEqual([expect.objectContaining({ ...house, ChildCount: 4 })]);
    const genreId = musicGenres.Items[0]!.Id;
    expect((await json<ItemList>(host, `/Genres?ParentId=lib-music&UserId=${USER}`)).Items).toEqual([
      expect.objectContaining({ ...house, Id: genreId }),
    ]);
    expect((await json<ItemList>(host, `/Genres?IncludeItemTypes=Audio&UserId=${USER}`)).Items).toEqual([
      expect.objectContaining({ Id: genreId, Name: 'House', ChildCount: 3 }),
    ]);
    expect(await json<Item>(host, `/MusicGenres/House?UserId=${USER}`)).toMatchObject({ ...house, Id: genreId });
    expect(await json<Item>(host, `/Users/${USER}/Items/${genreId}`)).toMatchObject({
      Id: genreId,
      Name: 'House',
      ImageTags: house.ImageTags,
    });

    const songs = await json<ItemList>(
      host,
      `/Users/${USER}/Items?GenreIds=${genreId}&IncludeItemTypes=Audio&Recursive=true`,
    );
    expect(songs.Items.map((song) => song.Id).sort()).toEqual(tracks.map((track) => track.id).sort());
    for (const song of songs.Items) {
      expect(song).toMatchObject({ Genres: ['House'], GenreItems: [{ Name: 'House', Id: genreId }] });
    }
    const albums = await json<ItemList>(
      host,
      `/Users/${USER}/Items?GenreIds=${genreId}&IncludeItemTypes=MusicAlbum&Recursive=true`,
    );
    expect(albums.Items.map((item) => item.Id)).toEqual([album.id]);

    for (const path of [
      `/Items/${genreId}/Images/Primary?maxWidth=300`,
      '/MusicGenres/House/Images/Primary',
      '/Genres/House/Images/Primary',
    ]) {
      const res = await host.req(`/jellyfin${path}`, { redirect: 'manual' });
      expect(res.status, path).toBe(302);
      expect(res.headers.get('Location'), path).toBe(COVER);
    }
  });

  it('music-9: resolves a host group once per request across lists, item details, filters and playlists', async () => {
    const artwork = 'https://host.test/music-genres/electronic-v1.png';
    const load = vi.fn(async () => ({
      group: (tags: readonly string[]) => tags.map((tag) => tag === 'House' ? 'Electronic' : tag),
      cover: (name: string) => name === 'electronic' ? artwork : undefined,
    }));
    const host = await createHost({ basePath: '/jellyfin', musicGenres: load });
    const { album, tracks } = await fileDiscovery(host);
    const track = tracks[0]!;
    await json(host, `/Users/${USER}/Views`);
    expect(load).not.toHaveBeenCalled();

    const genre = { Name: 'Electronic', Id: 'genre-electronic', Type: 'MusicGenre', ImageTags: { Primary: 'electronic-v1' } };
    for (const path of ['/MusicGenres', '/Genres?ParentId=lib-music']) {
      const result = await json<ItemList>(host, path);
      expect(result.Items).toEqual([expect.objectContaining({ ...genre, ChildCount: 4 })]);
    }
    expect(load).toHaveBeenCalledTimes(2);
    for (const path of ['/MusicGenres/Electronic', `/Users/${USER}/Items/${genre.Id}`]) {
      expect(await json(host, path)).toMatchObject(genre);
    }
    for (const endpoint of ['Filters', 'Filters2']) {
      expect(await json(host, `/Items/${endpoint}?ParentId=lib-music`)).toMatchObject({ Genres: ['Electronic'] });
    }
    const names = { Genres: ['Electronic'], GenreItems: [{ Id: genre.Id, Name: genre.Name }] };
    load.mockClear();
    const songs = await json<ItemList>(host, `/Users/${USER}/Items?GenreIds=${genre.Id}&IncludeItemTypes=Audio&Recursive=true`);
    expect(load).toHaveBeenCalledTimes(1);
    expect(songs.Items).toHaveLength(tracks.length);
    for (const song of songs.Items) expect(song).toMatchObject(names);
    const albums = await json<ItemList>(host, '/Items?Genres=Electronic&IncludeItemTypes=MusicAlbum&Recursive=true');
    expect(albums.Items).toEqual([expect.objectContaining({ ...names, Id: album.id, ImageTags: { Primary: 'front-500' } })]);
    expect(await json(host, `/Items/${track.id}`)).toMatchObject(names);
    expect((await json<Item[]>(host, `/Items/${track.id}/Ancestors`))[0]).toMatchObject(names);
    const playlist = await json<Item>(host, `/Playlists?Name=Mix&MediaType=Audio&UserId=${USER}&Ids=${track.id}`, { method: 'POST' });
    const entries = await json<ItemList>(host, `/Playlists/${playlist.Id}/Items?UserId=${USER}`);
    expect(entries.Items[0]).toMatchObject(names);
    for (const address of [`Items/${genre.Id}`, 'MusicGenres/Electronic', 'Genres/Electronic']) {
      const image = await host.req(`/jellyfin/${address}/Images/Primary`);
      expect(image.headers.get('Location')).toBe(artwork);
    }
  });

  it('music-9: respects absent group art and keeps the original styles for non-music', async () => {
    const host = await createHost({
      basePath: '/jellyfin',
      musicGenres: { group: () => ['Dance'], cover: (name) => name === 'house' ? COVER : undefined },
    });
    const { album } = await fileDiscovery(host);
    const genres = await json<ItemList>(host, '/MusicGenres');
    expect(genres.Items[0]).toMatchObject({ Name: 'Dance', ImageTags: {} });
    expect((await host.req('/jellyfin/Items/genre-dance/Images/Primary')).status).toBe(404);
    expect((await host.req(`/jellyfin/Items/${album.id}/Images/Primary`)).headers.get('Location')).toBe(COVER);
    await host.addLibrary('lib-movies', 'movies');
    const movie = await host.catalog.findOrCreateItem(
      { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
      { libraryId: 'lib-movies', card: { title: 'Inception', details: { genres: ['House'] } } },
    );
    await host.catalog.addFile(movie.id, {
      storageId: 'host-drive', remoteId: 'movie', path: 'Inception.mkv', name: 'Inception.mkv', size: 100,
    });
    const movies = await json<ItemList>(host, '/Genres?ParentId=lib-movies');
    expect(movies.Items).toEqual([expect.objectContaining({ Name: 'House', Type: 'Genre' })]);
    expect(await json(host, `/Items/${movie.id}`)).toMatchObject({ Genres: ['House'] });
    expect(await json(host, '/Genres/House')).toMatchObject({ ImageTags: {} });
    expect((await json<ItemList>(host, '/Genres')).Items).toContainEqual(
      expect.objectContaining({ Name: 'House', ImageTags: {} }),
    );
  });
});

describe('a playlist of tracks', () => {
  it('playlists-2: names each track as its album does', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const { artist, album, tracks } = await fileDiscovery(host);
    const { Id } = await json<{ Id: string }>(
      host,
      `/Playlists?Name=Mix&MediaType=Audio&UserId=${USER}&Ids=${tracks.map((t) => t.id).join(',')}`,
      { method: 'POST' },
    );

    const fromAlbum = await json<ItemList>(host, `/Users/${USER}/Items?ParentId=${album.id}`);
    const playlist = await json<ItemList>(host, `/Playlists/${Id}/Items?UserId=${USER}`);
    expect(playlist.Items).toHaveLength(3);
    for (const item of playlist.Items) {
      const named = {
        Album: 'Discovery',
        AlbumId: album.id,
        AlbumArtist: 'Daft Punk',
        AlbumArtists: [{ Name: 'Daft Punk', Id: artist.id }],
        ArtistItems: [{ Name: 'Daft Punk', Id: artist.id }],
        AlbumPrimaryImageTag: expect.any(String),
      };
      expect(item).toMatchObject(named);
      expect(fromAlbum.Items.find((i) => i.Id === item.Id)).toMatchObject({
        ...named,
        AlbumPrimaryImageTag: item['AlbumPrimaryImageTag'],
      });
    }
  });
});

describe('lyrics', () => {
  type Track = Awaited<ReturnType<typeof fileDiscovery>>['tracks'][number];
  const SYNCED = '[ti:One More Time]\n[00:01.50]One more time\n[00:04.00][00:08.25]We\'re gonna celebrate';

  async function withLyrics() {
    const asked: string[][] = [];
    const read: string[] = [];
    let texts = new Map<string, string>();
    let missing = new Set<string>();
    const host = await createHost({
      basePath: '/jellyfin',
      lyrics: {
        async missing(itemIds) {
          asked.push(itemIds);
          return new Set(itemIds.filter((id) => missing.has(id)));
        },
        async read(fileId) {
          read.push(fileId);
          const text = texts.get(fileId);
          return text ? { text } : null;
        },
      },
    });
    const filed = await fileDiscovery(host);
    const [veridis, aerodynamic, oneMoreTime] = filed.tracks as [Track, Track, Track];
    const fileOf = async (itemId: string) =>
      (await host.db.select().from(schema.mediaFiles).where(eq(schema.mediaFiles.itemId, itemId)))[0]!.id;
    texts = new Map([
      [await fileOf(oneMoreTime.id), SYNCED],
      [await fileOf(veridis.id), '\n  Plain words\nSecond line  \n\n'],
    ]);
    missing = new Set([aerodynamic.id]);
    return { host, asked, read, ...filed, veridis, aerodynamic, oneMoreTime, fileOf };
  }

  it('music-4: reports which tracks have lyrics and serves them', async () => {
    const { host, asked, read, album, veridis, aerodynamic, oneMoreTime, fileOf } = await withLyrics();

    const tracks = await json<ItemList>(
      host,
      `/Users/${USER}/Items?ParentId=${album.id}&IncludeItemTypes=Audio&SortBy=ParentIndexNumber,IndexNumber,SortName`,
    );
    expect(tracks.Items.map((t) => [t.Name, t['HasLyrics']])).toEqual([
      ['One More Time', true],
      ['Aerodynamic', false],
      ['Veridis Quo', true],
    ]);
    expect(asked).toEqual([expect.arrayContaining([veridis.id, aerodynamic.id, oneMoreTime.id])]);
    expect(read).toEqual([]);

    type Info = { MediaSources: Array<{ MediaStreams: Array<Record<string, unknown>> }> };
    const streams = async (id: string) =>
      (await json<Info>(host, `/Items/${id}/PlaybackInfo?userId=${USER}`, { method: 'POST' })).MediaSources[0]!
        .MediaStreams;
    expect(await streams(oneMoreTime.id)).toEqual([
      expect.objectContaining({ Type: 'Audio', Index: 0 }),
      expect.objectContaining({ Type: 'Lyric', Index: 1, IsExternal: true }),
    ]);
    expect((await streams(aerodynamic.id)).map((s) => s['Type'])).toEqual(['Audio']);
    const detail = await json<Item & { MediaSources: Info['MediaSources'] }>(host, `/Users/${USER}/Items/${oneMoreTime.id}`);
    expect(detail['HasLyrics']).toBe(true);
    expect(detail.MediaSources[0]!.MediaStreams.map((s) => s['Type'])).toEqual(['Audio', 'Lyric']);

    expect(await json(host, `/Audio/${oneMoreTime.id}/Lyrics`)).toEqual({
      Metadata: { IsSynced: true },
      Lyrics: [
        { Text: 'One more time', Start: 15_000_000 },
        { Text: "We're gonna celebrate", Start: 40_000_000 },
        { Text: "We're gonna celebrate", Start: 82_500_000 },
      ],
    });
    expect(read).toEqual([await fileOf(oneMoreTime.id)]);
    expect(await json(host, `/Audio/${veridis.id}/Lyrics`)).toEqual({
      Metadata: { IsSynced: false },
      Lyrics: [{ Text: '  Plain words' }, { Text: 'Second line' }],
    });
    for (const id of [aerodynamic.id, album.id, 'no-such-item']) {
      expect((await host.authed(`/jellyfin/Audio/${id}/Lyrics`)).status, id).toBe(404);
    }
  });

  it('music-4: reports no lyrics when the host has none to offer', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    const { album, tracks } = await fileDiscovery(host);
    const listed = await json<ItemList>(host, `/Users/${USER}/Items?ParentId=${album.id}&IncludeItemTypes=Audio`);
    expect(listed.Items.map((t) => t['HasLyrics'])).toEqual([false, false, false]);
    expect((await host.authed(`/jellyfin/Audio/${tracks[0]!.id}/Lyrics`)).status).toBe(404);
  });
});
