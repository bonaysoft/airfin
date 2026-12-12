import { and, eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { HOST_USER, createHost, wireUserId } from './helpers/host';

type Host = Awaited<ReturnType<typeof createHost>>;

const USER = wireUserId(HOST_USER.id);
const BREAKING_BAD = { provider: 'tmdb-tv', externalId: '1396' };

const stored = (remoteId: string, path: string) => ({
  storageId: 'host-drive',
  remoteId,
  path,
  name: path.split('/').pop()!,
  size: 1000,
});

async function json<T = { Items: Array<Record<string, unknown>>; TotalRecordCount: number }>(
  host: Host,
  path: string,
): Promise<T> {
  const res = await host.authed(`/jellyfin${path}`);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

async function createLibraries(host: Host) {
  await host.addLibrary('lib-movies', 'movies');
  await host.addLibrary('lib-shows', 'tvshows');
  await host.addLibrary('lib-music', 'music');
  await host.addLibrary('lib-books', 'books');
}

// A series with one held and one virtual episode.
async function fileBreakingBad(host: Host) {
  const series = await host.catalog.findOrCreateItem(
    { type: 'Series', ...BREAKING_BAD },
    { libraryId: 'lib-shows', card: { title: 'Breaking Bad', year: 2008, status: 'Ended' } },
  );
  const pilot = await host.catalog.findOrCreateItem(
    { type: 'Episode', series: BREAKING_BAD, seasonNumber: 1, episodeNumber: 1 },
    { card: { title: 'Pilot', premiereDate: '2008-01-20' } },
  );
  const missing = await host.catalog.findOrCreateItem(
    { type: 'Episode', series: BREAKING_BAD, seasonNumber: 1, episodeNumber: 2 },
    { card: { title: 'Ghost Episode', premiereDate: '2008-01-27' } },
  );
  await host.catalog.addFile(pilot.id, stored('bb-s01e01', 'Shows/Breaking Bad/S01E01.mkv'));
  return { series, pilot, missing };
}

describe('the catalog of items', () => {
  it('catalog-1: files every kind in one table and finds each by its outside id', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const { catalog } = host;

    const movieKey = { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' } as const;
    const movie = await catalog.findOrCreateItem(movieKey, {
      libraryId: 'lib-movies',
      card: { title: 'Inception', year: 2010 },
      externalIds: [{ provider: 'imdb', externalId: 'tt1375666' }],
    });
    const { series, pilot } = await fileBreakingBad(host);

    const artistKey = { type: 'MusicArtist', provider: 'musicbrainz-artist', externalId: 'mb-daft' } as const;
    const artist = await catalog.findOrCreateItem(artistKey, {
      libraryId: 'lib-music',
      card: { title: 'Daft Punk' },
    });
    const albumKey = { type: 'MusicAlbum', provider: 'musicbrainz-release-group', externalId: 'mb-discovery' } as const;
    const album = await catalog.findOrCreateItem(albumKey, {
      parentId: artist.id,
      card: { title: 'Discovery', year: 2001 },
    });
    const trackKey = { type: 'Audio', provider: 'musicbrainz-recording', externalId: 'mb-omt' } as const;
    const track = await catalog.findOrCreateItem(trackKey, {
      parentId: album.id,
      indexNumber: 1,
      parentIndexNumber: 1,
      card: { title: 'One More Time', details: { creators: ['Daft Punk'] } },
    });

    const bookKey = { type: 'Book', provider: 'openlibrary-work', externalId: 'OL45804W' } as const;
    const book = await catalog.findOrCreateItem(bookKey, {
      libraryId: 'lib-books',
      card: { title: 'Dune', details: { creators: ['Frank Herbert'] } },
    });
    const audiobookKey = { type: 'AudioBook', provider: 'audible', externalId: 'B002V1OF70' } as const;
    const audiobook = await catalog.findOrCreateItem(audiobookKey, {
      libraryId: 'lib-books',
      card: { title: 'Dune (Unabridged)' },
    });

    // Every kind is a row of the one items table.
    const rows = await host.db.select().from(schema.mediaItems);
    expect(rows.map((row) => row.type).sort()).toEqual(
      ['Audio', 'AudioBook', 'Book', 'Episode', 'Episode', 'Movie', 'MusicAlbum', 'MusicArtist', 'Season', 'Series'].sort(),
    );

    expect((await catalog.findItem(movieKey))?.id).toBe(movie.id);
    expect(
      (await catalog.findItem({ type: 'Movie', provider: 'imdb', externalId: 'tt1375666' }))?.id,
    ).toBe(movie.id);
    expect((await catalog.findItem({ type: 'Series', ...BREAKING_BAD }))?.id).toBe(series.id);
    expect(
      (await catalog.findItem({ type: 'Episode', series: BREAKING_BAD, seasonNumber: 1, episodeNumber: 1 }))?.id,
    ).toBe(pilot.id);
    expect((await catalog.findItem({ type: 'Season', series: BREAKING_BAD, seasonNumber: 1 }))?.id).toBe(
      pilot.parentId,
    );
    expect((await catalog.findItem(albumKey))?.id).toBe(album.id);
    expect((await catalog.findItem(trackKey))?.id).toBe(track.id);
    expect((await catalog.findItem(bookKey))?.id).toBe(book.id);
    expect((await catalog.findItem(audiobookKey))?.id).toBe(audiobook.id);

    // A track knows its album and its album artist; a child is filed in its parent's library.
    expect(track).toMatchObject({ parentId: album.id, rootId: artist.id, libraryId: 'lib-music' });

    // An id of one kind does not find a work of another kind.
    expect(await catalog.findItem({ type: 'Series', provider: 'tmdb-movie', externalId: '27205' })).toBeNull();

    // Filing a known work again returns the work that is there, unchanged.
    const again = await catalog.findOrCreateItem(movieKey, {
      libraryId: 'lib-movies',
      card: { title: 'Another title' },
    });
    expect(again).toMatchObject({ id: movie.id, title: 'Inception' });

    // The same file filed again stays one file.
    await catalog.addFile(movie.id, stored('inception', 'Movies/Inception (2010).mkv'));
    await catalog.addFile(movie.id, stored('inception', 'Movies/Inception (2010)/Inception.mkv'));
    const files = await host.db.select().from(schema.mediaFiles).where(eq(schema.mediaFiles.itemId, movie.id));
    expect(files).toHaveLength(1);
    expect(files[0]!.remotePath).toBe('Movies/Inception (2010)/Inception.mkv');
  });

  it('catalog-3: a standalone recording leaves the album track and album virtual', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await host.addLibrary('lib-music', 'music');
    const { catalog } = host;
    const album = await catalog.findOrCreateItem(
      { type: 'MusicAlbum', provider: 'musicbrainz-release-group', externalId: 'discovery' },
      { libraryId: 'lib-music', card: { title: 'Discovery' } },
    );
    const card = { title: 'One More Time', details: { creators: ['Daft Punk'] } };
    const trackKey = { type: 'Audio', provider: 'musicbrainz-track', externalId: 'track' } as const;
    const track = await catalog.findOrCreateItem(trackKey, { parentId: album.id, card });
    const key = { type: 'Audio', provider: 'musicbrainz-recording', externalId: 'recording' } as const;
    const song = await catalog.findOrCreateItem(key, { libraryId: 'lib-music', card });
    await catalog.addFile(song.id, stored('single', 'Music/One More Time.flac'));

    expect(await catalog.findItem(key)).toMatchObject({ id: song.id, parentId: null, rootId: null });
    expect(await catalog.findItem(trackKey)).toMatchObject({ id: track.id, parentId: album.id, addedAt: null });
    expect((await catalog.getItem(album.id))?.addedAt).toBeNull();
    const visible = await json(host, '/Items?Recursive=true&IncludeItemTypes=Audio,MusicAlbum');
    expect(visible.Items).toMatchObject([{ Id: song.id, ProviderIds: { MusicBrainzRecording: 'recording' } }]);

    await catalog.addFile(track.id, stored('track', 'Music/Discovery/01.flac'));
    await catalog.removeFile('host-drive', { remoteId: 'single' });
    expect((await catalog.findItem(key))?.addedAt).toBeNull();
    expect(await catalog.findItem(trackKey)).toMatchObject({ parentId: album.id, addedAt: expect.any(Number) });
    expect((await catalog.getItem(album.id))?.addedAt).toEqual(expect.any(Number));
  });

  it('catalog-1: refuses an episode whose series is not filed', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await expect(
      host.catalog.findOrCreateItem({
        type: 'Episode',
        series: { provider: 'tmdb-tv', externalId: '404' },
        seasonNumber: 1,
        episodeNumber: 1,
      }),
    ).rejects.toThrow(/No series/);
  });

  it('catalog-2: shows a virtual item in no client list', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const { catalog, db } = host;

    // Held works, so every list has something to show.
    const movie = await catalog.findOrCreateItem(
      { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
      {
        libraryId: 'lib-movies',
        card: {
          title: 'Inception',
          year: 2010,
          communityRating: 8.8,
          details: { genres: ['Science Fiction'], people: [{ Name: 'Leonardo DiCaprio', Type: 'Actor' }] },
        },
      },
    );
    await catalog.addFile(movie.id, stored('inception', 'Movies/Inception (2010).mkv'));
    const { series, missing } = await fileBreakingBad(host);

    // Virtual works of every kind, each named Ghost, with a genre, a person and a year no held
    // work has.
    const ghostCard = (title: string) => ({
      title,
      year: 1901,
      communityRating: 9.9,
      details: { genres: ['Ghost Genre'], people: [{ Name: 'Ghost Person', Type: 'Actor' }] },
    });
    const ghosts = [
      await catalog.findOrCreateItem(
        { type: 'Movie', provider: 'tmdb-movie', externalId: '1' },
        { libraryId: 'lib-movies', card: ghostCard('Ghost Movie') },
      ),
      await catalog.findOrCreateItem(
        { type: 'Series', provider: 'tmdb-tv', externalId: '2' },
        { libraryId: 'lib-shows', card: ghostCard('Ghost Series') },
      ),
      await catalog.findOrCreateItem(
        { type: 'Season', series: { provider: 'tmdb-tv', externalId: '2' }, seasonNumber: 1 },
        { card: ghostCard('Ghost Season') },
      ),
      await catalog.findOrCreateItem(
        { type: 'MusicArtist', provider: 'musicbrainz-artist', externalId: '3' },
        { libraryId: 'lib-music', card: ghostCard('Ghost Artist') },
      ),
      await catalog.findOrCreateItem(
        { type: 'Book', provider: 'openlibrary-work', externalId: '5' },
        { libraryId: 'lib-books', card: ghostCard('Ghost Book') },
      ),
      await catalog.findOrCreateItem(
        { type: 'AudioBook', provider: 'audible', externalId: '6' },
        { libraryId: 'lib-books', card: ghostCard('Ghost Audiobook') },
      ),
      await catalog.findOrCreateItem(
        { type: 'Person', provider: 'tmdb-person', externalId: '7' },
        { card: ghostCard('Ghost Author') },
      ),
      missing,
    ];
    const ghostAlbum = await catalog.findOrCreateItem(
      { type: 'MusicAlbum', provider: 'musicbrainz-release-group', externalId: '4' },
      { parentId: ghosts[3]!.id, card: ghostCard('Ghost Album') },
    );
    const ghostTrack = await catalog.findOrCreateItem(
      { type: 'Audio', provider: 'musicbrainz-recording', externalId: '8' },
      { parentId: ghostAlbum.id, indexNumber: 1, card: ghostCard('Ghost Track') },
    );
    ghosts.push(ghostAlbum, ghostTrack);

    // The user saved, started and finished virtual works, and put them in a playlist.
    const now = Date.now();
    await db.insert(schema.userPlayback).values(
      ghosts.map((ghost) => ({
        userId: HOST_USER.id,
        itemId: ghost.id,
        positionTicks: 600_000_000,
        favoritedAt: now,
        lastPlayedAt: now,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const playlistRes = await host.authed('/jellyfin/Playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Name: 'Mixed', Ids: [movie.id, ...ghosts.map((g) => g.id)] }),
    });
    expect(playlistRes.status).toBe(200);
    const playlistId = ((await playlistRes.json()) as { Id: string }).Id;
    const entries = await db.select().from(schema.customListItems);
    expect(entries).toHaveLength(ghosts.length + 1);
    const collectionRes = await host.authed(
      `/jellyfin/Collections?Name=Box&Ids=${[movie.id, ghosts[0]!.id].join(',')}`,
      { method: 'POST' },
    );
    expect(collectionRes.status).toBe(200);
    const collectionId = ((await collectionRes.json()) as { Id: string }).Id;

    const types = 'Movie,Series,Season,Episode,MusicArtist,MusicAlbum,Audio,Book,AudioBook,Person';
    const lists = [
      `/Users/${USER}/Items`,
      `/Users/${USER}/Items?Recursive=true`,
      `/Users/${USER}/Items?Recursive=true&IncludeItemTypes=${types}`,
      `/Items?Recursive=true&IncludeItemTypes=${types}&SortBy=DateCreated&SortOrder=Descending`,
      `/Items?SearchTerm=ghost&Recursive=true`,
      `/Items?SearchTerm=ghost&Recursive=true&IncludeItemTypes=${types}`,
      `/Items?Recursive=true&Filters=IsFavorite`,
      `/Items?Recursive=true&IsFavorite=true&IncludeItemTypes=${types}`,
      `/Items?Recursive=true&Filters=IsResumable`,
      `/Items?Recursive=true&Genres=Ghost%20Genre`,
      `/Items?Recursive=true&Years=1901`,
      `/Items?Recursive=true&Person=Ghost%20Person`,
      `/Items?Recursive=true&MediaTypes=Audio,Video,Book`,
      `/Items?Ids=${ghosts.map((g) => g.id).join(',')}`,
      ...['lib-movies', 'lib-shows', 'lib-music', 'lib-books'].flatMap((lib) => [
        `/Items?ParentId=${lib}`,
        `/Items?ParentId=${lib}&Recursive=true`,
        `/Users/${USER}/Items/Latest?ParentId=${lib}`,
        `/Items/Filters?ParentId=${lib}`,
        `/Genres?ParentId=${lib}`,
        `/Artists?ParentId=${lib}`,
        `/Artists/AlbumArtists?ParentId=${lib}`,
      ]),
      `/Items?ParentId=${series.id}&Recursive=true`,
      `/Items?ParentId=${ghosts[3]!.id}&Recursive=true`,
      `/Items?ArtistIds=${ghosts[3]!.id}&Recursive=true&IncludeItemTypes=MusicAlbum,Audio`,
      `/Items?AlbumIds=${ghostAlbum.id}&Recursive=true`,
      `/Items?ParentId=${playlistId}`,
      `/Items?ParentId=${collectionId}`,
      `/Playlists/${playlistId}/Items`,
      `/Users/${USER}/Items/Latest`,
      `/Users/${USER}/Items/Latest?IncludeItemTypes=${types}`,
      `/Users/${USER}/Items/Resume`,
      `/UserItems/Resume?MediaTypes=Audio,Video,Book`,
      `/Items/Counts`,
      `/Items/Filters`,
      `/Genres`,
      `/Persons`,
      `/Items/Suggestions`,
      `/Items/Suggestions?Type=${types}`,
      `/Movies/Recommendations`,
      `/Shows/NextUp`,
      `/Shows/NextUp?SeriesId=${series.id}`,
      `/Shows/NextUp?SeriesId=${ghosts[1]!.id}`,
      `/Shows/${series.id}/Seasons`,
      `/Shows/${series.id}/Episodes`,
      `/Shows/${ghosts[1]!.id}/Seasons`,
      `/Shows/${ghosts[1]!.id}/Episodes`,
      `/Items/${movie.id}/Similar`,
      `/Items/${ghosts[0]!.id}/Similar`,
      `/Items/${ghostAlbum.id}/InstantMix`,
    ];

    let shown = '';
    for (const path of lists) {
      const res = await host.authed(`/jellyfin${path}`);
      expect(res.status, path).toBe(200);
      const text = await res.text();
      expect(text, path).not.toMatch(/Ghost|1901/);
      for (const ghost of ghosts) expect(text, path).not.toContain(ghost.id);
      shown += text;
    }
    // The lists were not simply empty: they show what the library holds.
    for (const held of ['Inception', 'Breaking Bad', 'Pilot', 'Science Fiction', 'Leonardo DiCaprio']) {
      expect(shown).toContain(held);
    }

    const counts = await json<Record<string, number>>(host, '/Items/Counts');
    expect(counts).toMatchObject({
      MovieCount: 1,
      SeriesCount: 1,
      EpisodeCount: 1,
      ArtistCount: 0,
      AlbumCount: 0,
      SongCount: 0,
      BookCount: 0,
    });
    // The playlist and the collection count only what the client is shown.
    const playlist = await json<{ ChildCount: number }>(host, `/Users/${USER}/Items/${playlistId}`);
    expect(playlist.ChildCount).toBe(1);
  });

  it('catalog-3: holds an item and its parents while it has a file', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const { catalog } = host;
    const { series, pilot, missing } = await fileBreakingBad(host);

    const names = async () =>
      (await json(host, '/Items?Recursive=true&IncludeItemTypes=Series,Season,Episode')).Items.map(
        (item) => `${item['Type']}:${item['Name']}`,
      ).sort();
    expect(await names()).toEqual(['Episode:Pilot', 'Season:Season 1', 'Series:Breaking Bad']);

    // The second episode arrives.
    await catalog.addFile(missing.id, stored('bb-s01e02', 'Shows/Breaking Bad/S01E02.mkv'));
    expect(await names()).toEqual([
      'Episode:Ghost Episode',
      'Episode:Pilot',
      'Season:Season 1',
      'Series:Breaking Bad',
    ]);

    // The user watches the pilot halfway, then both files go away.
    await host.authed('/jellyfin/Sessions/Playing/Progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ItemId: pilot.id, PositionTicks: 9_000_000_000 }),
    });
    expect(await catalog.removeFile('host-drive', { remoteId: 'bb-s01e02' })).toBe(1);
    expect(await names()).toEqual(['Episode:Pilot', 'Season:Season 1', 'Series:Breaking Bad']);
    expect(await catalog.removeFile('host-drive', { path: 'Shows/Breaking Bad/S01E01.mkv' })).toBe(1);
    expect(await names()).toEqual([]);

    // The works stay in the catalog, virtual, with the user's position.
    const kept = await catalog.findItem({ type: 'Series', ...BREAKING_BAD });
    expect(kept).toMatchObject({ id: series.id, addedAt: null });
    const [state] = await host.db
      .select()
      .from(schema.userPlayback)
      .where(eq(schema.userPlayback.itemId, pilot.id));
    expect(state).toMatchObject({ userId: HOST_USER.id, positionTicks: 9_000_000_000 });

    // The file comes back under the same work, and the position is still there.
    await catalog.addFile(pilot.id, stored('bb-s01e01-new', 'Shows/Breaking Bad/S01E01.1080p.mkv'));
    const resume = await json(host, `/Users/${USER}/Items/Resume`);
    expect(resume.Items).toEqual([
      expect.objectContaining({
        Id: pilot.id,
        SeriesName: 'Breaking Bad',
        UserData: expect.objectContaining({ PlaybackPositionTicks: 9_000_000_000 }),
      }),
    ]);

    // Rebuilding from the files gives the same answer as the catalog kept.
    const held = async () =>
      (await host.db.select().from(schema.mediaItems))
        .filter((row) => row.addedAt !== null)
        .map((row) => row.id)
        .sort();
    const before = await held();
    await catalog.rebuildHeld();
    expect(await held()).toEqual(before);
    expect(before).toEqual([series.id, pilot.parentId, pilot.id].sort());
  });

  it('catalog-4: returns missing episodes only to a client that asks for them', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const { series, pilot, missing } = await fileBreakingBad(host);

    const held = await json(host, `/Shows/${series.id}/Episodes`);
    expect(held.Items.map((item) => item['Id'])).toEqual([pilot.id]);
    expect(held.Items[0]).toMatchObject({ LocationType: 'FileSystem' });

    const asked = await json(host, `/Shows/${series.id}/Episodes?IsMissing=true`);
    expect(asked.Items).toEqual([
      expect.objectContaining({
        Id: missing.id,
        Name: 'Ghost Episode',
        LocationType: 'Virtual',
        IndexNumber: 2,
        ParentIndexNumber: 1,
      }),
    ]);
    expect(asked.Items[0]).not.toHaveProperty('MediaSources');
  });

  it('catalog-5: refreshes the card fields a source gives and keeps the rest', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const { catalog } = host;
    const { series } = await fileBreakingBad(host);
    expect(series.refreshedAt).toBeNull();

    await catalog.refreshItem(series.id, {
      status: 'Continuing',
      premiereDate: '2008-01-20',
      details: { creators: ['Vince Gilligan'], posterPath: '/bb.jpg' },
    });
    const refreshed = await catalog.refreshItem(series.id, {
      status: 'Ended',
      details: { overview: 'A chemistry teacher turns to crime.' },
      externalIds: [{ provider: 'imdb', externalId: 'tt0903747' }],
    });
    expect(refreshed).toMatchObject({
      title: 'Breaking Bad',
      year: 2008,
      premiereDate: '2008-01-20',
      status: 'Ended',
      details: {
        creators: ['Vince Gilligan'],
        posterPath: '/bb.jpg',
        overview: 'A chemistry teacher turns to crime.',
      },
    });
    expect(refreshed.refreshedAt).toBeGreaterThan(0);

    const detail = await json<Record<string, unknown>>(host, `/Users/${USER}/Items/${series.id}`);
    expect(detail).toMatchObject({
      Status: 'Ended',
      PremiereDate: '2008-01-20',
      Overview: 'A chemistry teacher turns to crime.',
      ProviderIds: { Tmdb: '1396', Imdb: 'tt0903747' },
      ChildCount: 1,
    });
  });

  it('catalog-6: removes everything under a removed item', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const { catalog, db } = host;
    const { series } = await fileBreakingBad(host);

    await catalog.removeItem(series.id);

    expect((await json(host, '/Items?Recursive=true&IncludeItemTypes=Series,Season,Episode')).Items).toEqual([]);
    expect(await catalog.findItem({ type: 'Series', ...BREAKING_BAD })).toBeNull();
    expect(await db.select().from(schema.mediaItems).where(isNull(schema.mediaItems.deletedAt))).toEqual([]);
    expect(await db.select().from(schema.mediaFiles).where(isNull(schema.mediaFiles.deletedAt))).toEqual([]);
    // The rows stay as tombstones.
    expect(await db.select().from(schema.mediaItems)).toHaveLength(4);

    // Its outside id can be filed again, as a new work.
    const again = await catalog.findOrCreateItem(
      { type: 'Series', ...BREAKING_BAD },
      { libraryId: 'lib-shows', card: { title: 'Breaking Bad' } },
    );
    expect(again.id).not.toBe(series.id);
    await catalog.findOrCreateItem({ type: 'Episode', series: BREAKING_BAD, seasonNumber: 1, episodeNumber: 1 });
  });

  it('catalog-7: keeps a text position and the time of a favourite with the play state', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await createLibraries(host);
    const book = await host.catalog.findOrCreateItem(
      { type: 'Book', provider: 'openlibrary-work', externalId: 'OL45804W' },
      { libraryId: 'lib-books', card: { title: 'Dune' } },
    );
    await host.catalog.addFile(book.id, stored('dune', 'Books/Dune.epub'));

    const before = Date.now();
    const fav = await host.authed(`/jellyfin/Users/${USER}/FavoriteItems/${book.id}`, { method: 'POST' });
    expect(fav.status).toBe(200);
    expect(await fav.json()).toMatchObject({ IsFavorite: true });

    const state = and(
      eq(schema.userPlayback.userId, HOST_USER.id),
      eq(schema.userPlayback.itemId, book.id),
    );
    const [saved] = await host.db.select().from(schema.userPlayback).where(state);
    expect(saved!.favoritedAt).toBeGreaterThanOrEqual(before);

    // The host records where the reader is; a favourite set again keeps its first time.
    const cfi = 'epubcfi(/6/14!/4/2/10/1:120)';
    await host.db.update(schema.userPlayback).set({ textPosition: cfi }).where(state);
    await host.authed(`/jellyfin/Users/${USER}/FavoriteItems/${book.id}`, { method: 'POST' });
    const [kept] = await host.db.select().from(schema.userPlayback).where(state);
    expect(kept).toMatchObject({ textPosition: cfi, favoritedAt: saved!.favoritedAt });

    const favourites = await json(host, '/Items?Recursive=true&Filters=IsFavorite&IncludeItemTypes=Book');
    expect(favourites.Items).toEqual([
      expect.objectContaining({ Id: book.id, MediaType: 'Book', UserData: expect.objectContaining({ IsFavorite: true }) }),
    ]);

    const unfav = await host.authed(`/jellyfin/Users/${USER}/FavoriteItems/${book.id}`, { method: 'DELETE' });
    expect(await unfav.json()).toMatchObject({ IsFavorite: false });
    const [cleared] = await host.db.select().from(schema.userPlayback).where(state);
    expect(cleared).toMatchObject({ favoritedAt: null, textPosition: cfi });
  });
});
