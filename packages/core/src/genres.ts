import { and, asc, eq, inArray } from 'drizzle-orm';
import type { JellyfinDatabase } from './db';
import { imageTag } from './dto';
import { makeGenreId } from './ids';
import { genresOf, heldItem, loadItemNames } from './items';
import { mediaItems, type ItemType, type MediaItemRow } from './schema';

type GenreSource = Pick<MediaItemRow, 'type' | 'parentId' | 'details'>;

// The genres of each row, reading a track's album from the rows or else from the database.
export async function loadGenres(
  db: JellyfinDatabase,
  rows: Array<GenreSource & { id: string }>,
): Promise<(item: GenreSource) => string[]> {
  const known = new Map(rows.map((row) => [row.id, row.details.genres]));
  const albums = await loadItemNames(
    db,
    rows
      .filter((row) => row.type === 'Audio' && !row.details.genres?.length && row.parentId && !known.has(row.parentId))
      .map((row) => row.parentId),
  );
  return (item) =>
    genresOf(item, item.parentId ? (known.get(item.parentId) ?? albums.get(item.parentId)?.genres) : undefined);
}

export const MUSIC_GENRE_ITEM_TYPES: ItemType[] = ['MusicAlbum', 'Audio'];

// [spec: music-8] A genre borrows the cover of the first album, by sort title, filed under it.
export async function loadGenreCovers(db: JellyfinDatabase): Promise<Map<string, string>> {
  const albums = await db
    .select({ details: mediaItems.details })
    .from(mediaItems)
    .where(and(heldItem, eq(mediaItems.type, 'MusicAlbum')))
    .orderBy(asc(mediaItems.sortTitle), asc(mediaItems.id));
  const covers = new Map<string, string>();
  for (const { details } of albums) {
    if (!details.posterPath) continue;
    for (const genre of details.genres ?? []) {
      const key = genre.trim().toLowerCase();
      if (key && !covers.has(key)) covers.set(key, details.posterPath);
    }
  }
  return covers;
}

// The name a genre is filed under, from the lower-cased name a request path carries.
export async function findGenreName(
  db: JellyfinDatabase,
  lowerName: string,
  types?: ItemType[],
): Promise<string | undefined> {
  const rows = await db
    .select({ details: mediaItems.details })
    .from(mediaItems)
    .where(and(heldItem, types ? inArray(mediaItems.type, types) : undefined));
  for (const { details } of rows) {
    const name = details.genres?.find((genre) => genre.trim().toLowerCase() === lowerName);
    if (name) return name.trim();
  }
  return undefined;
}

export function formatGenreDto(options: {
  name: string;
  serverId: string;
  type: 'Genre' | 'MusicGenre';
  coverPath?: string;
  childCount?: number;
}) {
  return {
    Name: options.name,
    ServerId: options.serverId,
    Id: makeGenreId(options.name),
    Type: options.type,
    IsFolder: true,
    ...(options.childCount !== undefined ? { ChildCount: options.childCount } : {}),
    ImageTags: options.coverPath ? { Primary: imageTag(options.coverPath) } : {},
    BackdropImageTags: [],
  };
}
