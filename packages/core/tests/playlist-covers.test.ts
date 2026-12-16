import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { HOST_USER, createHost, wireUserId } from './helpers/host';

type Host = Awaited<ReturnType<typeof createHost>>;
type ItemDetail = { ImageTags: Record<string, string> };

const USER = wireUserId(HOST_USER.id);

// A cover the host stored as an absolute address outside TMDB, as Airtrove stores a
// playlist's cover. Its last path segment is what a Jellyfin client uses as a cache key.
const ABSOLUTE_COVER = 'http://localhost:7171/api/playlist-covers/pl-cover/fb892e4afe819c1b';
const ABSOLUTE_TAG = 'fb892e4afe819c1b';

// An album's cover, as a music library holds it. A song without its own cover shows this.
const ALBUM_COVER = 'https://coverartarchive.org/release-group/mb-song-album/front-500.jpg';
const ALBUM_TAG = 'front-500';

async function detail(host: Host, id: string): Promise<ItemDetail> {
  const res = await host.authed(`/jellyfin/Users/${USER}/Items/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ItemDetail;
}

async function createPlaylist(host: Host, name: string, ids: string[]): Promise<string> {
  const res = await host.authed('/jellyfin/Playlists', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ Name: name, Ids: ids }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { Id: string }).Id;
}

async function setCover(host: Host, playlistId: string, posterPath: string): Promise<void> {
  await host.db
    .update(schema.customLists)
    .set({ details: { posterPath }, updatedAt: Date.now() })
    .where(eq(schema.customLists.id, playlistId));
}

describe('playlist and collection covers', () => {
  it('reports the last path segment of an absolute cover as its Primary tag, like an item, and still serves it [spec: playlists-3]', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await host.addLibrary('lib-movies', 'movies');

    // An item with the same absolute cover reports its last path segment.
    const movie = await host.catalog.findOrCreateItem(
      { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
      {
        libraryId: 'lib-movies',
        card: { title: 'Inception', year: 2010, details: { posterPath: ABSOLUTE_COVER } },
      },
    );
    expect((await detail(host, movie.id)).ImageTags.Primary).toBe(ABSOLUTE_TAG);

    // A playlist whose cover is the same absolute address reports the same tag.
    const playlistId = await createPlaylist(host, 'Covers', [movie.id]);
    await setCover(host, playlistId, ABSOLUTE_COVER);
    expect((await detail(host, playlistId)).ImageTags.Primary).toBe(ABSOLUTE_TAG);

    // The image route still serves the cover, as it is.
    const img = await host.authed(`/jellyfin/Items/${playlistId}/Images/Primary`);
    expect(img.status).toBe(302);
    expect(img.headers.get('Location')).toBe(ABSOLUTE_COVER);
  });

  it('reports the last path segment of a relative cover as its Primary tag, and serves it through TMDB', async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await host.addLibrary('lib-movies', 'movies');

    const movie = await host.catalog.findOrCreateItem(
      { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
      { libraryId: 'lib-movies', card: { title: 'Inception', year: 2010 } },
    );

    const playlistId = await createPlaylist(host, 'Covers', [movie.id]);
    await setCover(host, playlistId, '/frozen1-poster.jpg');
    expect((await detail(host, playlistId)).ImageTags.Primary).toBe('frozen1-poster');

    const img = await host.authed(`/jellyfin/Items/${playlistId}/Images/Primary`);
    expect(img.status).toBe(302);
    expect(img.headers.get('Location')).toBe('https://image.tmdb.org/t/p/w780/frozen1-poster.jpg');
  });

  it("uses a held song's album cover as its playlist's cover when the song has none [spec: playlists-4]", async () => {
    const host = await createHost({ basePath: '/jellyfin' });
    await host.addLibrary('lib-music', 'music');
    const { catalog } = host;

    // The album holds the cover; the track has none of its own.
    const album = await catalog.findOrCreateItem(
      { type: 'MusicAlbum', provider: 'musicbrainz-release-group', externalId: 'mb-song-album' },
      { libraryId: 'lib-music', card: { title: 'Song Album', year: 2001, details: { posterPath: ALBUM_COVER } } },
    );
    const track = await catalog.findOrCreateItem(
      { type: 'Audio', provider: 'musicbrainz-recording', externalId: 'mb-song-track' },
      { parentId: album.id, card: { title: 'Song', details: { creators: ['Artist'] } } },
    );
    await catalog.addFile(track.id, {
      storageId: 'host-drive',
      remoteId: 'song',
      path: 'Music/Song.flac',
      name: 'Song.flac',
      size: 30_000_000,
      mediaInfo: { audioCodec: 'flac', bitrate: 900_000, sampleRate: 44_100, channels: 2 },
    });

    const playlistId = await createPlaylist(host, 'Song Covers', [track.id]);
    expect((await detail(host, playlistId)).ImageTags.Primary).toBe(ALBUM_TAG);

    const img = await host.authed(`/jellyfin/Items/${playlistId}/Images/Primary`);
    expect(img.status).toBe(302);
    expect(img.headers.get('Location')).toBe(ALBUM_COVER);
  });
});
