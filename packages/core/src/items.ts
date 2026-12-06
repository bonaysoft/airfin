import { and, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { JellyfinDatabase } from './db';
import { mediaItemExternalIds, mediaItems, type ItemType } from './schema';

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
    for (const row of rows) map.set(row.id, { title: row.title, posterPath: row.details.posterPath });
  }
  return map;
}
