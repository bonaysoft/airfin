import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { requireJellyfinAuth } from '../auth';
import { resolveTargetUserId } from '../user-ids';
import type { JellyfinEnv, JellyfinUser } from '../context';
import type { JellyfinDatabase } from '../db';
import { formatBaseItemDto } from '../dto';
import { generateId, makeGenreId } from '../ids';
import {
  findGenreName,
  formatGenreDto,
  loadGenreCovers,
  loadGenres,
  MUSIC_GENRE_ITEM_TYPES,
} from '../genres';
import { EXTERNAL_ID_PROVIDERS, heldItem, liveItem, loadNameOptions, mediaTypeOf } from '../items';
import {
  customListItems,
  customLists,
  libraries,
  mediaItemExternalIds,
  mediaItems,
  userPlayback,
  userPreferences,
  ITEM_TYPES,
  type CustomListRow,
  type ItemType,
  type MediaItemRow,
} from '../schema';

export function makePersonId(name: string): string {
  return `person-${encodeURIComponent(name.trim().toLowerCase())}`;
}

export function decodePersonId(id: string): string | null {
  if (!id.startsWith('person-')) return null;
  try {
    return decodeURIComponent(id.slice('person-'.length));
  } catch {
    return null;
  }
}

export interface CustomListSummaryInfo {
  childCount: number;
  posterPath: string | null;
  backdropPath: string | null;
  // [spec: playlists-1]
  mediaType: 'Audio' | 'Video' | undefined;
}

function listMediaType(type: ItemType): 'Audio' | 'Video' | undefined {
  const mediaType = mediaTypeOf(type);
  if (mediaType === 'Audio') return 'Audio';
  return mediaType ? 'Video' : undefined;
}

function requestedMediaType(value: unknown): 'Audio' | 'Video' | undefined {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (name === 'audio') return 'Audio';
  if (name === 'video') return 'Video';
  return undefined;
}

function imagePathToTag(path?: string | null, fallback = 'primary'): string | undefined {
  if (!path) return undefined;
  return path.replace(/^\//, '').replace(/\.[^.]+$/, '') || fallback;
}

export async function loadCustomListSummaryMap(
  db: JellyfinDatabase,
  listIds: string[],
): Promise<Map<string, CustomListSummaryInfo>> {
  const map = new Map<string, CustomListSummaryInfo>();
  if (listIds.length === 0) return map;

  // An entry the library does not hold yet is not shown, but says what the playlist is made of.
  const entries = await db
    .select({
      listId: customListItems.listId,
      type: mediaItems.type,
      details: mediaItems.details,
      addedAt: mediaItems.addedAt,
    })
    .from(customListItems)
    .innerJoin(mediaItems, eq(customListItems.itemId, mediaItems.id))
    .where(
      and(
        inArray(customListItems.listId, listIds),
        isNull(customListItems.deletedAt),
        liveItem,
      ),
    )
    .orderBy(asc(customListItems.position));

  for (const e of entries) {
    const cur = map.get(e.listId) ?? {
      childCount: 0,
      posterPath: null,
      backdropPath: null,
      mediaType: listMediaType(e.type),
    };
    map.set(e.listId, cur);
    if (e.addedAt === null) continue;
    cur.childCount += 1;
    if (!cur.posterPath) cur.posterPath = e.details.posterPath ?? e.details.stillPath ?? null;
    if (!cur.backdropPath) cur.backdropPath = e.details.backdropPath ?? e.details.stillPath ?? null;
    map.set(e.listId, cur);
  }
  return map;
}

export function formatCustomListDto(
  list: CustomListRow,
  serverId: string,
  summary?: CustomListSummaryInfo,
  isFavorite = false,
) {
  const childCount = summary?.childCount ?? 0;
  const fallbackPoster = summary?.posterPath ?? null;
  const fallbackBackdrop = summary?.backdropPath ?? null;

  const primaryTag = imagePathToTag(list.details.posterPath ?? fallbackPoster, 'primary');
  const backdropTag = imagePathToTag(list.details.backdropPath ?? fallbackBackdrop, 'backdrop');

  return {
    Name: list.name,
    ServerId: serverId,
    Id: list.id,
    Type: list.kind, // 'Playlist' | 'BoxSet'
    IsFolder: true,
    // [spec: playlists-1] Jellyfin creates a playlist of no known media as an audio playlist.
    MediaType:
      list.details.mediaType ?? summary?.mediaType ?? (list.kind === 'Playlist' ? 'Audio' : 'Video'),
    Overview: list.details.overview,
    DateCreated: new Date(list.createdAt).toISOString(),
    ChildCount: childCount,
    CanDelete: true,
    ProviderIds: list.tmdbCollectionId ? { Tmdb: String(list.tmdbCollectionId) } : {},
    ImageTags: primaryTag ? { Primary: primaryTag } : {},
    BackdropImageTags: backdropTag ? [backdropTag] : [],
    UserData: {
      PlaybackPositionTicks: 0,
      PlayCount: 0,
      IsFavorite: isFavorite,
      Played: false,
      Key: list.id,
    },
  };
}

const EXTRA_FAVORITES_PREF_KEY = 'favorites:extra';

async function loadPreference(db: JellyfinDatabase, userId: string, prefKey: string) {
  const [row] = await db
    .select()
    .from(userPreferences)
    .where(
      and(
        eq(userPreferences.userId, userId),
        eq(userPreferences.prefKey, prefKey),
        isNull(userPreferences.deletedAt),
      ),
    )
    .limit(1);
  return row;
}

async function savePreference(
  db: JellyfinDatabase,
  userId: string,
  prefKey: string,
  dataJson: string,
): Promise<void> {
  const now = Date.now();
  await db
    .insert(userPreferences)
    .values({ userId, prefKey, dataJson, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [userPreferences.userId, userPreferences.prefKey],
      set: { dataJson, updatedAt: now, deletedAt: null },
    });
}

export async function loadExtraFavorites(db: JellyfinDatabase, userId: string): Promise<Set<string>> {
  const row = await loadPreference(db, userId, EXTRA_FAVORITES_PREF_KEY);
  if (!row) return new Set();
  try {
    const parsed = JSON.parse(row.dataJson);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

export async function setExtraFavorite(
  db: JellyfinDatabase,
  userId: string,
  itemId: string,
  isFavorite: boolean,
): Promise<void> {
  const favs = await loadExtraFavorites(db, userId);
  if (isFavorite) favs.add(itemId);
  else favs.delete(itemId);

  await savePreference(db, userId, EXTRA_FAVORITES_PREF_KEY, JSON.stringify(Array.from(favs)));
}

export async function loadUserConfigOverride(
  db: JellyfinDatabase,
  userId: string,
): Promise<Record<string, unknown> | null> {
  const row = await loadPreference(db, userId, 'config');
  if (!row) return null;
  try {
    return JSON.parse(row.dataJson) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function getPermittedLibraryIds(db: JellyfinDatabase, user: JellyfinUser): Promise<string[]> {
  const allLibs = await db.select().from(libraries).where(isNull(libraries.deletedAt));
  const allowed = user.allowedLibraryIds;
  if (allowed === null) return allLibs.map((l) => l.id);
  return allLibs.filter((l) => allowed.includes(l.id)).map((l) => l.id);
}

function parseIdsCsv(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseTypesCsv(...raws: Array<string | undefined>): ItemType[] {
  const wanted = new Set(raws.flatMap((raw) => parseIdsCsv(raw)));
  return ITEM_TYPES.filter((type) => wanted.has(type));
}

export function registerJellyfinExtraRoutes(app: Hono<JellyfinEnv>): void {
  const resolveReqUserId = (c: Context<JellyfinEnv>): Promise<string | null> => {
    const currentUser = c.get('currentUser')!;
    const reqId =
      c.req.param('userId') || c.req.query('userId') || c.req.query('UserId') || currentUser.id;
    return resolveTargetUserId(c.get('auth'), currentUser, reqId);
  };

  // =========================================================
  // 1. User DisplayPreferences & Configuration Persistence
  // =========================================================

  app.get('/displaypreferences/:prefId', requireJellyfinAuth, async (c) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const prefId = c.req.param('prefId') || 'usersettings';
    const client = c.req.query('client') || c.req.query('Client') || 'emby';
    const prefKey = `display:${prefId}:${client}`;

    const saved = await loadPreference(c.get('db'), targetId, prefKey);

    const defaults = {
      Id: prefId,
      SortBy: 'SortName',
      RememberIndexing: false,
      PrimaryImageHeight: 250,
      PrimaryImageWidth: 250,
      CustomPrefs: {} as Record<string, string>,
      ScrollDirection: 'Horizontal',
      ShowBackdrop: true,
      RememberSorting: false,
      SortOrder: 'Ascending',
      ShowSidebar: false,
      Client: client,
    };

    if (saved) {
      try {
        return c.json({ ...defaults, ...(JSON.parse(saved.dataJson) as Record<string, unknown>) });
      } catch {
        // fall through to defaults
      }
    }
    return c.json(defaults);
  });

  app.post('/displaypreferences/:prefId', requireJellyfinAuth, async (c) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const prefId = c.req.param('prefId') || 'usersettings';
    const client = c.req.query('client') || c.req.query('Client') || 'emby';
    const prefKey = `display:${prefId}:${client}`;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    await savePreference(c.get('db'), targetId, prefKey, JSON.stringify(body));
    return c.body(null, 204);
  });

  const handleSaveUserConfig = async (c: Context<JellyfinEnv>) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    await savePreference(c.get('db'), targetId, 'config', JSON.stringify(body));
    return c.body(null, 204);
  };

  app.post('/users/configuration', requireJellyfinAuth, handleSaveUserConfig);
  app.post('/users/:userId/configuration', requireJellyfinAuth, handleSaveUserConfig);

  // =========================================================
  // 2. Genres, Persons, Suggestions & Movie Recommendations
  // =========================================================

  // [spec: music-8] A music library's genres are music genres, as Jellyfin lists them.
  const handleGenres = (music: boolean) => async (c: Context<JellyfinEnv>) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const targetLibs = parentId
      ? permittedLibs.includes(parentId)
        ? [parentId]
        : []
      : permittedLibs;
    if (targetLibs.length === 0) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const requestedTypes = parseTypesCsv(
      c.req.query('IncludeItemTypes'),
      c.req.query('includeItemTypes'),
    );
    const includeTypes = requestedTypes.length > 0 ? requestedTypes : music ? MUSIC_GENRE_ITEM_TYPES : [];
    const rows = await db
      .select({ id: mediaItems.id, type: mediaItems.type, parentId: mediaItems.parentId, details: mediaItems.details })
      .from(mediaItems)
      .where(
        and(
          heldItem,
          inArray(mediaItems.libraryId, targetLibs),
          includeTypes.length > 0 ? inArray(mediaItems.type, includeTypes) : undefined,
        ),
      );
    const genresOfRow = await loadGenres(db, rows);

    const genreCounts = new Map<string, number>();
    for (const r of rows) {
      for (const g of genresOfRow(r)) {
        const trimmed = g.trim();
        if (trimmed) genreCounts.set(trimmed, (genreCounts.get(trimmed) ?? 0) + 1);
      }
    }

    const searchTerm = (c.req.query('SearchTerm') || c.req.query('searchTerm') || '').trim().toLowerCase();
    const serverId = c.get('server').id;
    const sorted = Array.from(genreCounts.entries())
      .filter(([name]) => !searchTerm || name.toLowerCase().includes(searchTerm))
      .sort((a, b) => a[0].localeCompare(b[0]));

    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(200, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 100)));
    const paged = sorted.slice(startIndex, startIndex + limit);
    const [library] = parentId
      ? await db.select({ collectionType: libraries.collectionType }).from(libraries).where(eq(libraries.id, parentId))
      : [];
    const type = music || library?.collectionType === 'music' ? 'MusicGenre' : 'Genre';
    const covers = paged.length > 0 ? await loadGenreCovers(db) : new Map<string, string>();

    return c.json({
      Items: paged.map(([name, count]) =>
        formatGenreDto({ name, serverId, type, coverPath: covers.get(name.toLowerCase()), childCount: count }),
      ),
      TotalRecordCount: sorted.length,
      StartIndex: startIndex,
    });
  };

  const handleGenre = (music: boolean) => async (c: Context<JellyfinEnv>) => {
    const db = c.get('db');
    const lowerName = (c.req.param('name') ?? '').trim().toLowerCase();
    const name = await findGenreName(db, lowerName, music ? MUSIC_GENRE_ITEM_TYPES : undefined);
    if (!name) return c.json({ error: 'Genre not found' }, 404);
    const covers = await loadGenreCovers(db);
    return c.json(
      formatGenreDto({
        name,
        serverId: c.get('server').id,
        type: music ? 'MusicGenre' : 'Genre',
        coverPath: covers.get(lowerName),
      }),
    );
  };

  app.get('/genres', requireJellyfinAuth, handleGenres(false));
  app.get('/musicgenres', requireJellyfinAuth, handleGenres(true));
  app.get('/genres/:name', requireJellyfinAuth, handleGenre(false));
  app.get('/musicgenres/:name', requireJellyfinAuth, handleGenre(true));

  app.get('/persons', requireJellyfinAuth, async (c) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(100, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 30)));

    // Honor IsFavorite filter (Favorites page queries /Persons?Filters=IsFavorite)
    const filters = (c.req.query('Filters') || c.req.query('filters') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const isFavoriteQuery =
      (c.req.query('IsFavorite') || c.req.query('isFavorite') || '').toLowerCase() === 'true';
    const wantFavoritesOnly = isFavoriteQuery || filters.includes('isfavorite');
    const extraFavs = await loadExtraFavorites(db, targetId);
    if (wantFavoritesOnly && extraFavs.size === 0) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: startIndex });
    }

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const searchTerm = (c.req.query('SearchTerm') || c.req.query('searchTerm') || '').trim().toLowerCase();

    const rows = await db
      .select({ details: mediaItems.details })
      .from(mediaItems)
      .where(and(heldItem, inArray(mediaItems.libraryId, permittedLibs)));

    const peopleMap = new Map<
      string,
      { id: string; name: string; type: string; primaryImageTag?: string }
    >();
    for (const r of rows) {
      for (const p of r.details.people ?? []) {
        const name = String(p['Name'] ?? p['name'] ?? '').trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (searchTerm && !key.includes(searchTerm)) continue;
        const primaryImageTag = p['PrimaryImageTag'] ? String(p['PrimaryImageTag']) : undefined;
        const existing = peopleMap.get(key);
        const id = p['Id'] && /^\d+$/.test(String(p['Id'])) ? String(p['Id']) : makePersonId(name);
        if (!existing) {
          peopleMap.set(key, {
            id,
            name,
            type: String(p['Type'] ?? p['type'] ?? 'Actor'),
            primaryImageTag,
          });
        } else if (!existing.primaryImageTag && primaryImageTag) {
          existing.primaryImageTag = primaryImageTag;
          if (/^\d+$/.test(id)) existing.id = id;
        }
      }
    }

    const serverId = c.get('server').id;
    let all = Array.from(peopleMap.values());
    if (wantFavoritesOnly) {
      all = all.filter((p) => extraFavs.has(p.id) || extraFavs.has(makePersonId(p.name)));
    }
    all.sort((a, b) => a.name.localeCompare(b.name));
    const paged = all.slice(startIndex, startIndex + limit);
    return c.json({
      Items: paged.map((p) => {
        const isFav = extraFavs.has(p.id) || extraFavs.has(makePersonId(p.name));
        return {
          Name: p.name,
          ServerId: serverId,
          Id: p.id,
          Type: 'Person',
          Role: p.type,
          ImageTags: p.primaryImageTag ? { Primary: p.primaryImageTag } : {},
          UserData: {
            PlaybackPositionTicks: 0,
            PlayCount: 0,
            IsFavorite: isFav,
            Played: false,
            Key: p.id,
          },
        };
      }),
      TotalRecordCount: all.length,
      StartIndex: startIndex,
    });
  });

  app.get('/persons/:name', requireJellyfinAuth, (c) => {
    const rawName = c.req.param('name') || '';
    let name = rawName;
    try {
      name = decodeURIComponent(rawName);
    } catch {
      // keep raw
    }
    return c.json({
      Name: name,
      ServerId: c.get('server').id,
      Id: makePersonId(name),
      Type: 'Person',
    });
  });

  const handleSuggestions = async (c: Context<JellyfinEnv>) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const targetLibs = parentId ? permittedLibs.filter((id) => id === parentId) : permittedLibs;
    if (targetLibs.length === 0) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const targetTypes = parseTypesCsv(
      c.req.query('Type'),
      c.req.query('type'),
      c.req.query('IncludeItemTypes'),
      c.req.query('includeItemTypes'),
    );
    const limit = Math.min(50, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 20)));

    const rows = await db
      .select()
      .from(mediaItems)
      .where(
        and(
          heldItem,
          inArray(mediaItems.libraryId, targetLibs),
          targetTypes.length > 0 ? inArray(mediaItems.type, targetTypes) : isNull(mediaItems.parentId),
        ),
      )
      .orderBy(desc(mediaItems.communityRating), desc(mediaItems.addedAt))
      .limit(limit);

    const serverId = c.get('server').id;
    const token = c.get('authToken');
    const nameOptions = await loadNameOptions(db, rows, c.get('lyrics'));
    return c.json({
      Items: rows.map((item) => formatBaseItemDto({ item, serverId, ...nameOptions(item), token })),
      TotalRecordCount: rows.length,
      StartIndex: 0,
    });
  };

  app.get('/items/suggestions', requireJellyfinAuth, handleSuggestions);
  app.get('/users/:userId/items/suggestions', requireJellyfinAuth, handleSuggestions);

  app.get('/movies/recommendations', requireJellyfinAuth, async (c) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json([]);

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const targetLibs = parentId
      ? permittedLibs.includes(parentId)
        ? [parentId]
        : []
      : permittedLibs;
    if (targetLibs.length === 0) return c.json([]);

    const itemLimit = Math.min(12, Math.max(1, Number(c.req.query('ItemLimit') || c.req.query('itemLimit') || 8)));
    const categoryLimit = Math.min(6, Math.max(1, Number(c.req.query('CategoryLimit') || c.req.query('categoryLimit') || 3)));

    const movies = await db
      .select()
      .from(mediaItems)
      .where(and(heldItem, inArray(mediaItems.libraryId, targetLibs), eq(mediaItems.type, 'Movie')))
      .orderBy(desc(mediaItems.communityRating), desc(mediaItems.addedAt))
      .limit(60);

    if (movies.length === 0) return c.json([]);

    // Group top genres into recommendation shelves
    const byGenre = new Map<string, MediaItemRow[]>();
    for (const m of movies) {
      for (const g of m.details.genres ?? []) {
        const list = byGenre.get(g) ?? [];
        if (list.length < itemLimit) list.push(m);
        byGenre.set(g, list);
      }
    }

    const serverId = c.get('server').id;
    const token = c.get('authToken');
    const shelves = Array.from(byGenre.entries())
      .filter(([, list]) => list.length >= 2)
      .slice(0, categoryLimit)
      .map(([genre, list]) => ({
        CategoryId: makeGenreId(genre),
        BaselineItemName: genre,
        RecommendationType: 'SimilarToLikedItem',
        Items: list.map((item) => formatBaseItemDto({ item, serverId, token })),
      }));

    return c.json(shelves);
  });

  // =========================================================
  // 3. Playlists (CRUD + Add/Remove/Move Items)
  // =========================================================

  async function addItemsToCustomList(db: JellyfinDatabase, listId: string, itemIds: string[]) {
    if (itemIds.length === 0) return;
    const existing = await db
      .select()
      .from(customListItems)
      .where(and(eq(customListItems.listId, listId), isNull(customListItems.deletedAt)))
      .orderBy(asc(customListItems.position));

    let nextPos = existing.length > 0 ? existing[existing.length - 1]!.position + 1 : 0;
    const now = Date.now();

    for (const itemId of itemIds) {
      const [item] = await db.select({ id: mediaItems.id }).from(mediaItems).where(and(liveItem, eq(mediaItems.id, itemId))).limit(1);
      if (!item) continue;
      await db.insert(customListItems).values({
        id: generateId(),
        listId,
        itemId,
        position: nextPos++,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  app.post('/playlists', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const body = (await c.req.json().catch(() => ({}))) as {
      Name?: string;
      Ids?: string[];
      UserId?: string;
      MediaType?: string;
    };
    const name = (c.req.query('Name') || c.req.query('name') || body.Name || '').trim();
    if (!name) return c.json({ error: 'Playlist name is required' }, 400);

    const ids = [
      ...parseIdsCsv(c.req.query('Ids') || c.req.query('ids')),
      ...(Array.isArray(body.Ids) ? body.Ids : []),
    ];

    const mediaType = requestedMediaType(
      c.req.query('MediaType') || c.req.query('mediaType') || body.MediaType,
    );

    const id = generateId();
    const now = Date.now();
    const db = c.get('db');
    await db.insert(customLists).values({
      id,
      kind: 'Playlist',
      ownerUserId: currentUser.id,
      name,
      details: { mediaType },
      createdAt: now,
      updatedAt: now,
    });
    await addItemsToCustomList(db, id, Array.from(new Set(ids)));
    return c.json({ Id: id });
  });

  async function loadEditablePlaylist(c: Context<JellyfinEnv>, playlistId: string) {
    const currentUser = c.get('currentUser')!;
    const [list] = await c
      .get('db')
      .select()
      .from(customLists)
      .where(
        and(
          eq(customLists.id, playlistId),
          eq(customLists.kind, 'Playlist'),
          isNull(customLists.deletedAt),
        ),
      )
      .limit(1);
    if (!list) return { error: c.json({ error: 'Playlist not found' }, 404), list: null };
    if (!currentUser.isAdmin && list.ownerUserId && list.ownerUserId !== currentUser.id) {
      return { error: c.json({ error: 'Forbidden' }, 403), list: null };
    }
    return { error: null, list };
  }

  app.get('/playlists/:playlistId/items', requireJellyfinAuth, async (c) => {
    const playlistId = c.req.param('playlistId');
    if (!playlistId) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const { error } = await loadEditablePlaylist(c, playlistId);
    if (error) return error;

    const db = c.get('db');
    const entries = await db
      .select({ entry: customListItems, item: mediaItems })
      .from(customListItems)
      .innerJoin(mediaItems, eq(customListItems.itemId, mediaItems.id))
      .where(
        and(
          eq(customListItems.listId, playlistId),
          isNull(customListItems.deletedAt),
          heldItem,
        ),
      )
      .orderBy(asc(customListItems.position));

    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(200, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 100)));
    const paged = entries.slice(startIndex, startIndex + limit);

    const itemIds = paged.map((p) => p.item.id);
    const pbMap = new Map<string, typeof userPlayback.$inferSelect>();
    if (itemIds.length > 0) {
      const pbs = await db
        .select()
        .from(userPlayback)
        .where(
          and(
            eq(userPlayback.userId, targetId),
            inArray(userPlayback.itemId, itemIds),
            isNull(userPlayback.deletedAt),
          ),
        );
      for (const pb of pbs) pbMap.set(pb.itemId, pb);
    }

    const serverId = c.get('server').id;
    const token = c.get('authToken');
    const nameOptions = await loadNameOptions(db, paged.map((p) => p.item), c.get('lyrics'));
    return c.json({
      Items: paged.map(({ entry, item }) => ({
        ...formatBaseItemDto({ item, serverId, playback: pbMap.get(item.id), ...nameOptions(item), token }),
        PlaylistItemId: entry.id,
      })),
      TotalRecordCount: entries.length,
      StartIndex: startIndex,
    });
  });

  app.post('/playlists/:playlistId/items', requireJellyfinAuth, async (c) => {
    const playlistId = c.req.param('playlistId');
    if (!playlistId) return c.json({ error: 'Playlist not found' }, 404);
    const { error } = await loadEditablePlaylist(c, playlistId);
    if (error) return error;
    const ids = parseIdsCsv(c.req.query('Ids') || c.req.query('ids'));
    await addItemsToCustomList(c.get('db'), playlistId, ids);
    return c.body(null, 204);
  });

  app.delete('/playlists/:playlistId/items', requireJellyfinAuth, async (c) => {
    const playlistId = c.req.param('playlistId');
    if (!playlistId) return c.json({ error: 'Playlist not found' }, 404);
    const { error } = await loadEditablePlaylist(c, playlistId);
    if (error) return error;
    const entryIds = parseIdsCsv(c.req.query('EntryIds') || c.req.query('entryIds'));
    if (entryIds.length > 0) {
      const now = Date.now();
      await c
        .get('db')
        .update(customListItems)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(customListItems.listId, playlistId),
            inArray(customListItems.id, entryIds),
            isNull(customListItems.deletedAt),
          ),
        );
    }
    return c.body(null, 204);
  });

  app.post('/playlists/:playlistId/items/:entryId/move/:newIndex', requireJellyfinAuth, async (c) => {
    const playlistId = c.req.param('playlistId');
    const entryId = c.req.param('entryId');
    const newIndex = Math.max(0, Number(c.req.param('newIndex') || 0));
    if (!playlistId || !entryId) return c.body(null, 204);
    const { error } = await loadEditablePlaylist(c, playlistId);
    if (error) return error;

    const db = c.get('db');
    const rows = await db
      .select({ entry: customListItems, held: mediaItems.id })
      .from(customListItems)
      .leftJoin(mediaItems, and(eq(customListItems.itemId, mediaItems.id), heldItem))
      .where(and(eq(customListItems.listId, playlistId), isNull(customListItems.deletedAt)))
      .orderBy(asc(customListItems.position));

    const moved = rows.find((r) => r.entry.id === entryId);
    if (!moved) return c.body(null, 204);

    // The client counts only the entries it is shown, so the new index is among those.
    const rest = rows.filter((r) => r !== moved);
    const shown = rest.filter((r) => r.held !== null);
    const before = shown[newIndex];
    rest.splice(before ? rest.indexOf(before) : rest.length, 0, moved);

    const now = Date.now();
    for (const [position, { entry }] of rest.entries()) {
      if (entry.position === position) continue;
      await db
        .update(customListItems)
        .set({ position, updatedAt: now })
        .where(eq(customListItems.id, entry.id));
    }
    return c.body(null, 204);
  });

  // =========================================================
  // 4. Collections / BoxSets (CRUD + Add/Remove Items)
  // =========================================================

  app.post('/collections', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const body = (await c.req.json().catch(() => ({}))) as {
      Name?: string;
      Ids?: string[];
    };
    const name = (c.req.query('Name') || c.req.query('name') || body.Name || '').trim();
    if (!name) return c.json({ error: 'Collection name is required' }, 400);
    const ids = [
      ...parseIdsCsv(c.req.query('Ids') || c.req.query('ids')),
      ...(Array.isArray(body.Ids) ? body.Ids : []),
    ];

    const id = generateId();
    const now = Date.now();
    const db = c.get('db');
    await db.insert(customLists).values({
      id,
      kind: 'BoxSet',
      ownerUserId: currentUser.id,
      name,
      details: {},
      source: 'manual',
      createdAt: now,
      updatedAt: now,
    });
    await addItemsToCustomList(db, id, Array.from(new Set(ids)));
    return c.json({ Id: id });
  });

  app.post('/collections/:collectionId/items', requireJellyfinAuth, async (c) => {
    const collectionId = c.req.param('collectionId');
    if (!collectionId) return c.json({ error: 'Collection not found' }, 404);
    const ids = parseIdsCsv(c.req.query('Ids') || c.req.query('ids'));
    const db = c.get('db');

    // Avoid duplicate items in a collection
    const existing = await db
      .select({ itemId: customListItems.itemId })
      .from(customListItems)
      .where(and(eq(customListItems.listId, collectionId), isNull(customListItems.deletedAt)));
    const existingSet = new Set(existing.map((e) => e.itemId));
    const fresh = ids.filter((id) => !existingSet.has(id));
    await addItemsToCustomList(db, collectionId, fresh);
    return c.body(null, 204);
  });

  app.delete('/collections/:collectionId/items', requireJellyfinAuth, async (c) => {
    const collectionId = c.req.param('collectionId');
    if (!collectionId) return c.json({ error: 'Collection not found' }, 404);
    const ids = parseIdsCsv(c.req.query('Ids') || c.req.query('ids'));
    if (ids.length > 0) {
      const now = Date.now();
      await c
        .get('db')
        .update(customListItems)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(customListItems.listId, collectionId),
            inArray(customListItems.itemId, ids),
            isNull(customListItems.deletedAt),
          ),
        );
    }
    return c.body(null, 204);
  });

  // Update metadata of a custom Playlist / Collection (BoxSet) or MediaItem (Movie/Series/Season/Episode)
  app.post('/items/:itemId', requireJellyfinAuth, async (c) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const currentUser = c.get('currentUser')!;
    const db = c.get('db');
    const body = (await c.req.json().catch(() => ({}))) as {
      Name?: string;
      OriginalTitle?: string | null;
      ForcedSortName?: string | null;
      Overview?: string | null;
      PremiereDate?: string | null;
      ProductionYear?: number | null;
      CommunityRating?: number | null;
      Genres?: string[];
      ProviderIds?: Record<string, string | null>;
    };

    const [list] = await db
      .select()
      .from(customLists)
      .where(and(eq(customLists.id, itemId), isNull(customLists.deletedAt)))
      .limit(1);
    if (list) {
      if (!currentUser.isAdmin && list.ownerUserId && list.ownerUserId !== currentUser.id) {
        return c.json({ error: 'Forbidden' }, 403);
      }
      const nextName = typeof body.Name === 'string' && body.Name.trim() ? body.Name.trim() : list.name;
      const overview = body.Overview !== undefined ? body.Overview || undefined : list.details.overview;
      await db
        .update(customLists)
        .set({
          name: nextName,
          details: { ...list.details, overview },
          updatedAt: Date.now(),
        })
        .where(eq(customLists.id, itemId));
      return c.body(null, 204);
    }

    const [lib] = await db
      .select()
      .from(libraries)
      .where(and(eq(libraries.id, itemId), isNull(libraries.deletedAt)))
      .limit(1);
    if (lib) {
      if (!currentUser.isAdmin) return c.json({ error: 'Admin privileges required' }, 403);
      const nextName =
        typeof body.Name === 'string' && body.Name.trim() ? body.Name.trim() : lib.name;
      await db
        .update(libraries)
        .set({ name: nextName, updatedAt: Date.now() })
        .where(eq(libraries.id, itemId));
      return c.body(null, 204);
    }

    const [media] = await db
      .select()
      .from(mediaItems)
      .where(and(liveItem, eq(mediaItems.id, itemId)))
      .limit(1);
    if (!media) return c.json({ error: 'Item not found' }, 404);
    if (!currentUser.isAdmin) return c.json({ error: 'Admin privileges required' }, 403);

    const nextTitle =
      typeof body.Name === 'string' && body.Name.trim() ? body.Name.trim() : media.title;
    const nextSortTitle =
      typeof body.ForcedSortName === 'string' && body.ForcedSortName.trim()
        ? body.ForcedSortName.trim().toLowerCase()
        : nextTitle.replace(/^(?:the|a|an)\s+/i, '').trim().toLowerCase();

    const providerIdChanges: Array<{ provider: string; externalId: string | null }> = [];
    const rawTmdb = body.ProviderIds?.Tmdb ?? body.ProviderIds?.tmdb;
    const tmdbProvider =
      media.type === 'Movie'
        ? EXTERNAL_ID_PROVIDERS.tmdbMovie
        : media.type === 'Series'
          ? EXTERNAL_ID_PROVIDERS.tmdbTv
          : null;
    if (rawTmdb !== undefined && tmdbProvider) {
      providerIdChanges.push({
        provider: tmdbProvider,
        externalId: rawTmdb && Number.isFinite(Number(rawTmdb)) ? String(Number(rawTmdb)) : null,
      });
    }
    const rawImdb = body.ProviderIds?.Imdb ?? body.ProviderIds?.imdb;
    if (rawImdb !== undefined) {
      providerIdChanges.push({
        provider: EXTERNAL_ID_PROVIDERS.imdb,
        externalId: rawImdb?.trim() || null,
      });
    }

    for (const { provider, externalId } of providerIdChanges) {
      if (!externalId) continue;
      const [holder] = await db
        .select({ itemId: mediaItemExternalIds.itemId })
        .from(mediaItemExternalIds)
        .where(
          and(
            eq(mediaItemExternalIds.provider, provider),
            eq(mediaItemExternalIds.externalId, externalId),
            isNull(mediaItemExternalIds.deletedAt),
          ),
        )
        .limit(1);
      if (holder && holder.itemId !== media.id) {
        return c.json({ error: `${provider} ${externalId} belongs to another item` }, 409);
      }
    }

    const nextPremiere =
      body.PremiereDate !== undefined
        ? body.PremiereDate
          ? String(body.PremiereDate).slice(0, 10)
          : null
        : media.premiereDate;

    const now = Date.now();
    await db
      .update(mediaItems)
      .set({
        title: nextTitle,
        details: {
          ...media.details,
          originalTitle:
            body.OriginalTitle !== undefined
              ? body.OriginalTitle || undefined
              : media.details.originalTitle,
          overview: body.Overview !== undefined ? body.Overview || undefined : media.details.overview,
          genres: Array.isArray(body.Genres)
            ? body.Genres.filter((g) => typeof g === 'string' && g.trim())
            : media.details.genres,
        },
        sortTitle: nextSortTitle,
        premiereDate: nextPremiere,
        year:
          body.ProductionYear !== undefined
            ? body.ProductionYear && Number.isFinite(Number(body.ProductionYear))
              ? Number(body.ProductionYear)
              : null
            : media.year,
        communityRating:
          body.CommunityRating !== undefined
            ? body.CommunityRating != null && Number.isFinite(Number(body.CommunityRating))
              ? Number(body.CommunityRating)
              : null
            : media.communityRating,
        updatedAt: now,
      })
      .where(eq(mediaItems.id, itemId));

    for (const { provider, externalId } of providerIdChanges) {
      await db
        .update(mediaItemExternalIds)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(mediaItemExternalIds.itemId, media.id),
            eq(mediaItemExternalIds.provider, provider),
            isNull(mediaItemExternalIds.deletedAt),
          ),
        );
      if (externalId) {
        await db
          .insert(mediaItemExternalIds)
          .values({ id: generateId(), itemId: media.id, provider, externalId, createdAt: now, updatedAt: now });
      }
    }

    return c.body(null, 204);
  });

  // Delete a custom Playlist or Collection (BoxSet)
  app.delete('/items/:itemId', requireJellyfinAuth, async (c) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const currentUser = c.get('currentUser')!;
    const db = c.get('db');
    const [list] = await db
      .select()
      .from(customLists)
      .where(and(eq(customLists.id, itemId), isNull(customLists.deletedAt)))
      .limit(1);
    if (!list) return c.json({ error: 'Cannot delete media item' }, 403);
    if (!currentUser.isAdmin && list.ownerUserId !== currentUser.id) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    const now = Date.now();
    await db.update(customLists).set({ deletedAt: now, updatedAt: now }).where(eq(customLists.id, itemId));
    return c.body(null, 204);
  });
}
