import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { JellyfinVariables, MusicGenres } from './context';
import { chunkArray, D1_IN_CHUNK_SIZE, type JellyfinDatabase } from './db';
import type { LyricsProvider } from './lyrics';
import { mediaFiles, mediaItemExternalIds, mediaItems, userPlayback, type ItemType, type MediaItemRow, type UserPlaybackRow } from './schema';

// An item that is not a tombstone.
export const liveItem = isNull(mediaItems.deletedAt);

// An item the library holds, which is what Jellyfin clients are shown. A virtual item (no
// file under it) is in the catalog for members and the host, and in no client list.
export const heldItem = and(isNull(mediaItems.deletedAt), isNotNull(mediaItems.addedAt))!;

// The id namespaces the core itself reads or writes. A host may use any other name.
export const EXTERNAL_ID_PROVIDERS = {
  tmdbMovie: 'tmdb-movie',
  tmdbTv: 'tmdb-tv',
  tmdbPerson: 'tmdb-person',
  imdb: 'imdb',
  tvdb: 'tvdb',
  musicbrainzArtist: 'musicbrainz-artist',
  musicbrainzReleaseGroup: 'musicbrainz-release-group',
  musicbrainzRelease: 'musicbrainz-release',
  musicbrainzRecording: 'musicbrainz-recording',
  musicbrainzTrack: 'musicbrainz-track',
} as const;

export interface ExternalId {
  provider: string;
  externalId: string;
}

// The name Jellyfin clients know each namespace by, in an item's ProviderIds.
const PROVIDER_ID_KEYS: Record<string, string> = {
  'tmdb-movie': 'Tmdb',
  'tmdb-tv': 'Tmdb',
  'tmdb-person': 'Tmdb',
  imdb: 'Imdb',
  tvdb: 'Tvdb',
  'musicbrainz-artist': 'MusicBrainzArtist',
  'musicbrainz-release-group': 'MusicBrainzReleaseGroup',
  'musicbrainz-release': 'MusicBrainzAlbum',
  'musicbrainz-recording': 'MusicBrainzRecording',
  'musicbrainz-track': 'MusicBrainzTrack',
};

export function formatProviderIds(externalIds: ExternalId[] | undefined): Record<string, string> {
  const providerIds: Record<string, string> = {};
  for (const { provider, externalId } of externalIds ?? []) {
    const key = PROVIDER_ID_KEYS[provider];
    if (key) providerIds[key] = externalId;
  }
  return providerIds;
}

export const FOLDER_TYPES: ReadonlySet<ItemType> = new Set(['Series', 'Season', 'MusicArtist', 'MusicAlbum']);

// What a client plays an item as. A folder plays as nothing.
export function mediaTypeOf(type: ItemType): 'Video' | 'Audio' | 'Book' | undefined {
  if (type === 'Movie' || type === 'Episode') return 'Video';
  if (type === 'Audio' || type === 'AudioBook') return 'Audio';
  if (type === 'Book') return 'Book';
  return undefined;
}

export const MUSIC_GENRE_ITEM_TYPES: ItemType[] = ['MusicAlbum', 'Audio'];

export function hasMusicGenres(item: { type: ItemType }): boolean {
  return MUSIC_GENRE_ITEM_TYPES.includes(item.type);
}

// [spec: music-8] [spec: music-9]
export function genresOf(
  item: Pick<MediaItemRow, 'type' | 'details'>,
  musicGenres?: MusicGenres,
  albumGenres?: string[],
): string[] {
  const own = item.details.genres ?? [];
  const names = own.length > 0 || item.type !== 'Audio' ? own : (albumGenres ?? []);
  return musicGenres && hasMusicGenres(item) ? musicGenres.group(names) : names;
}

// D1 limits a statement to 100 bound parameters.
const IN_CHUNK = 80;

export async function loadExternalIds(
  db: JellyfinDatabase,
  itemIds: string[],
): Promise<Map<string, ExternalId[]>> {
  const map = new Map<string, ExternalId[]>();
  for (let start = 0; start < itemIds.length; start += IN_CHUNK) {
    const rows = await db
      .select()
      .from(mediaItemExternalIds)
      .where(
        and(
          inArray(mediaItemExternalIds.itemId, itemIds.slice(start, start + IN_CHUNK)),
          isNull(mediaItemExternalIds.deletedAt),
        ),
      );
    for (const row of rows) {
      const list = map.get(row.itemId) ?? [];
      list.push({ provider: row.provider, externalId: row.externalId });
      map.set(row.itemId, list);
    }
  }
  return map;
}

// An item's id in one namespace, such as its TMDB id.
export async function getExternalId(
  db: JellyfinDatabase,
  itemId: string,
  ...providers: string[]
): Promise<string | null> {
  const ids = (await loadExternalIds(db, [itemId])).get(itemId) ?? [];
  return ids.find((id) => providers.includes(id.provider))?.externalId ?? null;
}

export interface ItemName {
  title: string;
  posterPath?: string;
  genres?: string[];
}

// The title and artwork of the given items, for what a child shows of its parent and root.
export async function loadItemNames(
  db: JellyfinDatabase,
  itemIds: Array<string | null | undefined>,
): Promise<Map<string, ItemName>> {
  const ids = [...new Set(itemIds.filter((id): id is string => Boolean(id)))];
  const map = new Map<string, ItemName>();
  for (let start = 0; start < ids.length; start += IN_CHUNK) {
    const rows = await db
      .select({ id: mediaItems.id, title: mediaItems.title, details: mediaItems.details })
      .from(mediaItems)
      .where(inArray(mediaItems.id, ids.slice(start, start + IN_CHUNK)));
    for (const row of rows) map.set(row.id, { title: row.title, posterPath: row.details.posterPath, genres: row.details.genres });
  }
  return map;
}

function chunks<T>(values: T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < values.length; start += IN_CHUNK) result.push(values.slice(start, start + IN_CHUNK));
  return result;
}

const NAMED_TYPES: ReadonlySet<ItemType> = new Set(['Audio', 'MusicAlbum', 'Season', 'Episode']);

// What a list response shows of each row's parent and root: their titles, the album's cover
// for a track, and whether a track has lyrics.
export async function loadNameOptions(
  { db, lyrics, musicGenres }: Pick<JellyfinVariables, 'db' | 'lyrics' | 'musicGenres'>,
  rows: MediaItemRow[],
): Promise<
  (item: MediaItemRow) => {
    parentName?: string;
    rootName?: string;
    parentImagePath?: string;
    genres?: string[];
    embeddedCoverTag?: string;
    hasLyrics?: boolean;
  }
> {
  const groups = rows.some(hasMusicGenres) ? await musicGenres?.() : undefined;
  const named = rows.filter((r) => NAMED_TYPES.has(r.type));
  const names = await loadItemNames(
    db,
    named.flatMap((r) => [r.parentId, r.rootId]),
  );
  const audio = rows.filter((row) => row.type === 'Audio');
  const coverTags = new Map<string, string>();
  for (const chunk of chunks(audio.filter((row) => !row.details.posterPath).map((row) => row.id))) {
    const files = await db.select({
      id: mediaFiles.id, itemId: mediaFiles.itemId, mediaInfo: mediaFiles.mediaInfo, updatedAt: mediaFiles.updatedAt,
    }).from(mediaFiles).where(and(inArray(mediaFiles.itemId, chunk), isNull(mediaFiles.deletedAt)));
    for (const file of files) {
      if (file.mediaInfo?.embeddedCover && !coverTags.has(file.itemId)) {
        coverTags.set(file.itemId, `${file.id}-${file.updatedAt}`);
      }
    }
  }
  const hasLyrics = await lyricsOf(lyrics, audio.map((row) => row.id));
  return (item) => {
    if (!NAMED_TYPES.has(item.type)) return {};
    const parent = item.parentId ? names.get(item.parentId) : undefined;
    return {
      parentName: parent?.title,
      rootName: item.rootId ? names.get(item.rootId)?.title : undefined,
      parentImagePath: item.type === 'Audio' ? parent?.posterPath : undefined,
      genres: genresOf(item, groups, parent?.genres),
      ...(item.type === 'Audio' ? { hasLyrics: hasLyrics(item.id), embeddedCoverTag: coverTags.get(item.id) } : {}),
    };
  };
}

// Whether each track has lyrics: every one the host does not know to have none.
export async function lyricsOf(
  lyrics: LyricsProvider | undefined,
  itemIds: string[],
): Promise<(itemId: string) => boolean> {
  if (!lyrics) return () => false;
  const missing = itemIds.length > 0 ? await lyrics.missing(itemIds) : new Set<string>();
  return (itemId) => !missing.has(itemId);
}


export async function loadPlaybackMap(
  db: JellyfinDatabase,
  userId: string,
  itemIds: string[],
): Promise<Map<string, UserPlaybackRow>> {
  const map = new Map<string, UserPlaybackRow>();
  if (itemIds.length === 0) return map;
  for (const chunk of chunkArray(itemIds, D1_IN_CHUNK_SIZE)) {
    const rows = await db
      .select()
      .from(userPlayback)
      .where(
        and(
          eq(userPlayback.userId, userId),
          inArray(userPlayback.itemId, chunk),
          isNull(userPlayback.deletedAt),
        ),
      );
    for (const r of rows) {
      map.set(r.itemId, r);
    }
  }
  return map;
}
