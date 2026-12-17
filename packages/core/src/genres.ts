import { and, asc, eq, inArray } from 'drizzle-orm';
import type { JellyfinVariables } from './context';
import { imageTag } from './dto';
import { makeGenreId } from './ids';
import { genresOf, hasMusicGenres, heldItem, loadItemNames } from './items';
import { mediaItems, type ItemType, type MediaItemRow } from './schema';

type GenreDeps = Pick<JellyfinVariables, 'db' | 'musicGenres'>;
type GenreSource = Pick<MediaItemRow, 'type' | 'parentId' | 'details'>;

// The genres of each row, reading a track's album from the rows or else from the database.
export async function loadGenres(
  { db, musicGenres }: GenreDeps,
  rows: Array<GenreSource & { id: string }>,
): Promise<(item: GenreSource) => string[]> {
  const groups = rows.some(hasMusicGenres) ? await musicGenres?.() : undefined;
  const known = new Map(rows.map((row) => [row.id, row.details.genres]));
  const albums = await loadItemNames(
    db,
    rows
      .filter((row) => row.type === 'Audio' && !row.details.genres?.length && row.parentId && !known.has(row.parentId))
      .map((row) => row.parentId),
  );
  return (item) =>
    genresOf(item, groups, item.parentId ? (known.get(item.parentId) ?? albums.get(item.parentId)?.genres) : undefined);
}

// [spec: music-8] [spec: music-9]
export async function loadGenreCovers({ db, musicGenres }: GenreDeps): Promise<(key: string) => string | undefined> {
  if (musicGenres) {
    const groups = await musicGenres();
    return (key) => groups.cover(key);
  }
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
  return (key) => covers.get(key);
}

// The name a genre is filed under, from the lower-cased name a request path carries.
export async function findGenre(
  { db, musicGenres }: GenreDeps,
  lowerName: string,
  types?: ItemType[],
): Promise<{ name: string; music: boolean } | undefined> {
  const rows = await db
    .select({ type: mediaItems.type, details: mediaItems.details })
    .from(mediaItems)
    .where(and(heldItem, types ? inArray(mediaItems.type, types) : undefined));
  const groups = rows.some(hasMusicGenres) ? await musicGenres?.() : undefined;
  let other: string | undefined;
  for (const row of rows) {
    const name = genresOf(row, groups).find((genre) => genre.trim().toLowerCase() === lowerName);
    if (!name) continue;
    if (hasMusicGenres(row)) return { name: name.trim(), music: true };
    other ??= name.trim();
  }
  return other ? { name: other, music: false } : undefined;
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
