import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import {
  customListItems,
  customLists,
  libraries,
  mediaItems,
  userPlayback,
  userPreferences,
  users,
  type AppDatabase,
  type CustomListRow,
  type MediaItemRow,
  type UserRow,
} from '../db';
import {
  getAllowedLibraryIds,
  requireJellyfinAuth,
  resolveTargetUserId,
} from '../jellyfin/auth';
import { formatBaseItemDto } from '../jellyfin/dto';
import type { AppContext } from '../types/context';
import { generateId } from '../utils/crypto';

export function makeGenreId(name: string): string {
  return `genre-${encodeURIComponent(name.trim().toLowerCase())}`;
}

export function decodeGenreId(id: string): string | null {
  if (!id.startsWith('genre-')) return null;
  try {
    return decodeURIComponent(id.slice('genre-'.length));
  } catch {
    return null;
  }
}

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
}

function imagePathToTag(path?: string | null, fallback = 'primary'): string | undefined {
  if (!path) return undefined;
  return path.replace(/^\//, '').replace(/\.[^.]+$/, '') || fallback;
}

export async function loadCustomListSummaryMap(
  db: AppDatabase,
  listIds: string[],
): Promise<Map<string, CustomListSummaryInfo>> {
  const map = new Map<string, CustomListSummaryInfo>();
  if (listIds.length === 0) return map;

  const entries = await db
    .select({
      listId: customListItems.listId,
      posterPath: mediaItems.posterPath,
      backdropPath: mediaItems.backdropPath,
      stillPath: mediaItems.stillPath,
    })
    .from(customListItems)
    .innerJoin(mediaItems, eq(customListItems.itemId, mediaItems.id))
    .where(inArray(customListItems.listId, listIds))
    .orderBy(asc(customListItems.position));

  for (const e of entries) {
    const cur = map.get(e.listId) ?? { childCount: 0, posterPath: null, backdropPath: null };
    cur.childCount += 1;
    if (!cur.posterPath) cur.posterPath = e.posterPath ?? e.stillPath ?? null;
    if (!cur.backdropPath) cur.backdropPath = e.backdropPath ?? e.stillPath ?? null;
    map.set(e.listId, cur);
  }
  return map;
}

export function formatCustomListDto(
  list: CustomListRow,
  serverId: string,
  summary?: number | CustomListSummaryInfo,
  isFavorite = false,
) {
  const childCount = typeof summary === 'number' ? summary : (summary?.childCount ?? 0);
  const fallbackPoster = typeof summary === 'object' ? summary.posterPath : null;
  const fallbackBackdrop = typeof summary === 'object' ? summary.backdropPath : null;

  const primaryTag = imagePathToTag(list.posterPath ?? fallbackPoster, 'primary');
  const backdropTag = imagePathToTag(list.backdropPath ?? fallbackBackdrop, 'backdrop');

  return {
    Name: list.name,
    ServerId: serverId,
    Id: list.id,
    Type: list.kind, // 'Playlist' | 'BoxSet'
    IsFolder: true,
    MediaType: 'Video',
    Overview: list.overview ?? undefined,
    DateCreated: list.createdAt,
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

export async function loadExtraFavorites(db: AppDatabase, userId: string): Promise<Set<string>> {
  const [row] = await db
    .select()
    .from(userPreferences)
    .where(and(eq(userPreferences.userId, userId), eq(userPreferences.prefKey, EXTRA_FAVORITES_PREF_KEY)))
    .limit(1);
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
  db: AppDatabase,
  userId: string,
  itemId: string,
  isFavorite: boolean,
): Promise<void> {
  const favs = await loadExtraFavorites(db, userId);
  if (isFavorite) favs.add(itemId);
  else favs.delete(itemId);

  const now = new Date().toISOString();
  const dataJson = JSON.stringify(Array.from(favs));
  const [existing] = await db
    .select({ prefKey: userPreferences.prefKey })
    .from(userPreferences)
    .where(and(eq(userPreferences.userId, userId), eq(userPreferences.prefKey, EXTRA_FAVORITES_PREF_KEY)))
    .limit(1);

  if (existing) {
    await db
      .update(userPreferences)
      .set({ dataJson, updatedAt: now })
      .where(
        and(eq(userPreferences.userId, userId), eq(userPreferences.prefKey, EXTRA_FAVORITES_PREF_KEY)),
      );
  } else {
    await db.insert(userPreferences).values({
      userId,
      prefKey: EXTRA_FAVORITES_PREF_KEY,
      dataJson,
      updatedAt: now,
    });
  }
}

export async function loadUserConfigOverride(
  db: AppDatabase,
  userId: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select()
    .from(userPreferences)
    .where(and(eq(userPreferences.userId, userId), eq(userPreferences.prefKey, 'config')))
    .limit(1);
  if (!row) return null;
  try {
    return JSON.parse(row.dataJson) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function getPermittedLibraryIds(db: AppDatabase, user: UserRow): Promise<string[]> {
  const allLibs = await db.select().from(libraries);
  const allowed = getAllowedLibraryIds(user);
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

export function registerJellyfinExtraRoutes(app: Hono<AppContext>): void {
  const resolveReqUserId = (c: Context<AppContext>): string | null => {
    const currentUser = c.get('currentUser')!;
    const reqId =
      c.req.param('userId') || c.req.query('userId') || c.req.query('UserId') || currentUser.id;
    return resolveTargetUserId(currentUser, reqId);
  };

  // =========================================================
  // 1. User DisplayPreferences & Configuration Persistence
  // =========================================================

  app.get('/displaypreferences/:prefId', requireJellyfinAuth, async (c) => {
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const prefId = c.req.param('prefId') || 'usersettings';
    const client = c.req.query('client') || c.req.query('Client') || 'emby';
    const prefKey = `display:${prefId}:${client}`;

    const [saved] = await c
      .get('db')
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.userId, targetId), eq(userPreferences.prefKey, prefKey)))
      .limit(1);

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
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const prefId = c.req.param('prefId') || 'usersettings';
    const client = c.req.query('client') || c.req.query('Client') || 'emby';
    const prefKey = `display:${prefId}:${client}`;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = new Date().toISOString();
    const db = c.get('db');

    const [existing] = await db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.userId, targetId), eq(userPreferences.prefKey, prefKey)))
      .limit(1);

    if (existing) {
      await db
        .update(userPreferences)
        .set({ dataJson: JSON.stringify(body), updatedAt: now })
        .where(and(eq(userPreferences.userId, targetId), eq(userPreferences.prefKey, prefKey)));
    } else {
      await db.insert(userPreferences).values({
        userId: targetId,
        prefKey,
        dataJson: JSON.stringify(body),
        updatedAt: now,
      });
    }
    return c.body(null, 204);
  });

  const handleSaveUserConfig = async (c: Context<AppContext>) => {
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const now = new Date().toISOString();
    const db = c.get('db');

    const [existing] = await db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.userId, targetId), eq(userPreferences.prefKey, 'config')))
      .limit(1);

    if (existing) {
      await db
        .update(userPreferences)
        .set({ dataJson: JSON.stringify(body), updatedAt: now })
        .where(and(eq(userPreferences.userId, targetId), eq(userPreferences.prefKey, 'config')));
    } else {
      await db.insert(userPreferences).values({
        userId: targetId,
        prefKey: 'config',
        dataJson: JSON.stringify(body),
        updatedAt: now,
      });
    }
    return c.body(null, 204);
  };

  app.post('/users/configuration', requireJellyfinAuth, handleSaveUserConfig);
  app.post('/users/:userId/configuration', requireJellyfinAuth, handleSaveUserConfig);

  // =========================================================
  // 2. Genres, Persons, Suggestions & Movie Recommendations
  // =========================================================

  app.get('/genres', requireJellyfinAuth, async (c) => {
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!targetUser) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const targetLibs = parentId
      ? permittedLibs.includes(parentId)
        ? [parentId]
        : []
      : permittedLibs;
    if (targetLibs.length === 0) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const rows = await db
      .select({ genresJson: mediaItems.genresJson })
      .from(mediaItems)
      .where(inArray(mediaItems.libraryId, targetLibs));

    const genreCounts = new Map<string, number>();
    for (const r of rows) {
      if (!r.genresJson) continue;
      try {
        for (const g of JSON.parse(r.genresJson) as string[]) {
          const trimmed = g.trim();
          if (trimmed) genreCounts.set(trimmed, (genreCounts.get(trimmed) ?? 0) + 1);
        }
      } catch {
        // ignore
      }
    }

    const searchTerm = (c.req.query('SearchTerm') || c.req.query('searchTerm') || '').trim().toLowerCase();
    const serverId = c.env.SERVER_ID || 'airfin-server-0001';
    const sorted = Array.from(genreCounts.entries())
      .filter(([name]) => !searchTerm || name.toLowerCase().includes(searchTerm))
      .sort((a, b) => a[0].localeCompare(b[0]));

    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(200, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 100)));
    const paged = sorted.slice(startIndex, startIndex + limit);

    return c.json({
      Items: paged.map(([name, count]) => ({
        Name: name,
        ServerId: serverId,
        Id: makeGenreId(name),
        Type: 'Genre',
        ChildCount: count,
      })),
      TotalRecordCount: sorted.length,
      StartIndex: startIndex,
    });
  });

  app.get('/persons', requireJellyfinAuth, async (c) => {
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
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
      .select({ peopleJson: mediaItems.peopleJson })
      .from(mediaItems)
      .where(inArray(mediaItems.libraryId, permittedLibs));

    const peopleMap = new Map<
      string,
      { id: string; name: string; type: string; primaryImageTag?: string }
    >();
    for (const r of rows) {
      if (!r.peopleJson) continue;
      try {
        const list = JSON.parse(r.peopleJson) as Array<{
          Id?: string;
          Name?: string;
          name?: string;
          Type?: string;
          type?: string;
          PrimaryImageTag?: string;
        }>;
        for (const p of list) {
          const name = (p.Name ?? p.name ?? '').trim();
          if (!name) continue;
          const key = name.toLowerCase();
          if (searchTerm && !key.includes(searchTerm)) continue;
          const existing = peopleMap.get(key);
          const id = p.Id && /^\d+$/.test(String(p.Id)) ? String(p.Id) : makePersonId(name);
          if (!existing) {
            peopleMap.set(key, {
              id,
              name,
              type: p.Type ?? p.type ?? 'Actor',
              primaryImageTag: p.PrimaryImageTag || undefined,
            });
          } else if (!existing.primaryImageTag && p.PrimaryImageTag) {
            existing.primaryImageTag = p.PrimaryImageTag;
            if (/^\d+$/.test(id)) existing.id = id;
          }
        }
      } catch {
        // ignore
      }
    }

    const serverId = c.env.SERVER_ID || 'airfin-server-0001';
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
      ServerId: c.env.SERVER_ID || 'airfin-server-0001',
      Id: makePersonId(name),
      Type: 'Person',
    });
  });

  const handleSuggestions = async (c: Context<AppContext>) => {
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
    if (!targetUser) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const typeParam = (c.req.query('Type') || c.req.query('type') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const targetTypes = typeParam.length > 0 ? typeParam : ['Movie', 'Series'];
    const limit = Math.min(50, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 20)));

    const rows = await db
      .select()
      .from(mediaItems)
      .where(and(inArray(mediaItems.libraryId, permittedLibs), inArray(mediaItems.type, targetTypes)))
      .orderBy(desc(mediaItems.communityRating), desc(mediaItems.dateAdded))
      .limit(limit);

    const serverId = c.env.SERVER_ID || 'airfin-server-0001';
    const token = c.get('authToken');
    return c.json({
      Items: rows.map((item) => formatBaseItemDto({ item, serverId, token })),
      TotalRecordCount: rows.length,
      StartIndex: 0,
    });
  };

  app.get('/items/suggestions', requireJellyfinAuth, handleSuggestions);
  app.get('/users/:userId/items/suggestions', requireJellyfinAuth, handleSuggestions);

  app.get('/movies/recommendations', requireJellyfinAuth, async (c) => {
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const [targetUser] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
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
      .where(and(inArray(mediaItems.libraryId, targetLibs), eq(mediaItems.type, 'Movie')))
      .orderBy(desc(mediaItems.communityRating), desc(mediaItems.dateAdded))
      .limit(60);

    if (movies.length === 0) return c.json([]);

    // Group top genres into recommendation shelves
    const byGenre = new Map<string, MediaItemRow[]>();
    for (const m of movies) {
      if (!m.genresJson) continue;
      try {
        for (const g of JSON.parse(m.genresJson) as string[]) {
          const list = byGenre.get(g) ?? [];
          if (list.length < itemLimit) list.push(m);
          byGenre.set(g, list);
        }
      } catch {
        // ignore
      }
    }

    const serverId = c.env.SERVER_ID || 'airfin-server-0001';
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

  async function addItemsToCustomList(db: AppDatabase, listId: string, itemIds: string[]) {
    if (itemIds.length === 0) return;
    const existing = await db
      .select()
      .from(customListItems)
      .where(eq(customListItems.listId, listId))
      .orderBy(asc(customListItems.position));

    let nextPos = existing.length > 0 ? existing[existing.length - 1]!.position + 1 : 0;
    const now = new Date().toISOString();

    for (const itemId of itemIds) {
      const [item] = await db.select({ id: mediaItems.id }).from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
      if (!item) continue;
      await db.insert(customListItems).values({
        id: generateId(),
        listId,
        itemId,
        position: nextPos++,
        addedAt: now,
      });
    }
  }

  app.post('/playlists', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const body = (await c.req.json().catch(() => ({}))) as {
      Name?: string;
      Ids?: string[];
      UserId?: string;
    };
    const name = (c.req.query('Name') || c.req.query('name') || body.Name || '').trim();
    if (!name) return c.json({ error: 'Playlist name is required' }, 400);

    const ids = [
      ...parseIdsCsv(c.req.query('Ids') || c.req.query('ids')),
      ...(Array.isArray(body.Ids) ? body.Ids : []),
    ];

    const id = generateId();
    const now = new Date().toISOString();
    const db = c.get('db');
    await db.insert(customLists).values({
      id,
      kind: 'Playlist',
      ownerUserId: currentUser.id,
      name,
      overview: null,
      createdAt: now,
      updatedAt: now,
    });
    await addItemsToCustomList(db, id, Array.from(new Set(ids)));
    return c.json({ Id: id });
  });

  async function loadEditablePlaylist(c: Context<AppContext>, playlistId: string) {
    const currentUser = c.get('currentUser')!;
    const [list] = await c
      .get('db')
      .select()
      .from(customLists)
      .where(and(eq(customLists.id, playlistId), eq(customLists.kind, 'Playlist')))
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
    const targetId = resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const { error } = await loadEditablePlaylist(c, playlistId);
    if (error) return error;

    const db = c.get('db');
    const entries = await db
      .select({ entry: customListItems, item: mediaItems })
      .from(customListItems)
      .innerJoin(mediaItems, eq(customListItems.itemId, mediaItems.id))
      .where(eq(customListItems.listId, playlistId))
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
        .where(and(eq(userPlayback.userId, targetId), inArray(userPlayback.itemId, itemIds)));
      for (const pb of pbs) pbMap.set(pb.itemId, pb);
    }

    const serverId = c.env.SERVER_ID || 'airfin-server-0001';
    const token = c.get('authToken');
    return c.json({
      Items: paged.map(({ entry, item }) => ({
        ...formatBaseItemDto({ item, serverId, playback: pbMap.get(item.id), token }),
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
      await c
        .get('db')
        .delete(customListItems)
        .where(and(eq(customListItems.listId, playlistId), inArray(customListItems.id, entryIds)));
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
      .select()
      .from(customListItems)
      .where(eq(customListItems.listId, playlistId))
      .orderBy(asc(customListItems.position));

    const idx = rows.findIndex((r) => r.id === entryId);
    if (idx < 0) return c.body(null, 204);

    const [moved] = rows.splice(idx, 1);
    rows.splice(Math.min(newIndex, rows.length), 0, moved!);

    for (let i = 0; i < rows.length; i++) {
      await db
        .update(customListItems)
        .set({ position: i })
        .where(eq(customListItems.id, rows[i]!.id));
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
    const now = new Date().toISOString();
    const db = c.get('db');
    await db.insert(customLists).values({
      id,
      kind: 'BoxSet',
      ownerUserId: currentUser.id,
      name,
      overview: null,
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
      .where(eq(customListItems.listId, collectionId));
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
      await c
        .get('db')
        .delete(customListItems)
        .where(and(eq(customListItems.listId, collectionId), inArray(customListItems.itemId, ids)));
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

    const [list] = await db.select().from(customLists).where(eq(customLists.id, itemId)).limit(1);
    if (list) {
      if (!currentUser.isAdmin && list.ownerUserId && list.ownerUserId !== currentUser.id) {
        return c.json({ error: 'Forbidden' }, 403);
      }
      const nextName = typeof body.Name === 'string' && body.Name.trim() ? body.Name.trim() : list.name;
      const nextOverview = body.Overview !== undefined ? body.Overview : list.overview;
      await db
        .update(customLists)
        .set({
          name: nextName,
          overview: nextOverview,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(customLists.id, itemId));
      return c.body(null, 204);
    }

    const [lib] = await db.select().from(libraries).where(eq(libraries.id, itemId)).limit(1);
    if (lib) {
      if (!currentUser.isAdmin) return c.json({ error: 'Admin privileges required' }, 403);
      const nextName =
        typeof body.Name === 'string' && body.Name.trim() ? body.Name.trim() : lib.name;
      await db
        .update(libraries)
        .set({ name: nextName, updatedAt: new Date().toISOString() })
        .where(eq(libraries.id, itemId));
      return c.body(null, 204);
    }

    const [media] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!media) return c.json({ error: 'Item not found' }, 404);
    if (!currentUser.isAdmin) return c.json({ error: 'Admin privileges required' }, 403);

    const nextTitle =
      typeof body.Name === 'string' && body.Name.trim() ? body.Name.trim() : media.title;
    const nextSortTitle =
      typeof body.ForcedSortName === 'string' && body.ForcedSortName.trim()
        ? body.ForcedSortName.trim().toLowerCase()
        : nextTitle.replace(/^(?:the|a|an)\s+/i, '').trim().toLowerCase();

    const rawTmdb = body.ProviderIds?.Tmdb ?? body.ProviderIds?.tmdb;
    const nextTmdbId =
      rawTmdb !== undefined
        ? rawTmdb && Number.isFinite(Number(rawTmdb))
          ? Number(rawTmdb)
          : null
        : media.tmdbId;
    const rawImdb = body.ProviderIds?.Imdb ?? body.ProviderIds?.imdb;
    const nextImdbId = rawImdb !== undefined ? (rawImdb?.trim() || null) : media.imdbId;

    const nextPremiere =
      body.PremiereDate !== undefined
        ? body.PremiereDate
          ? String(body.PremiereDate).slice(0, 10)
          : null
        : media.premiereDate;

    await db
      .update(mediaItems)
      .set({
        title: nextTitle,
        originalTitle:
          body.OriginalTitle !== undefined ? (body.OriginalTitle || null) : media.originalTitle,
        sortTitle: nextSortTitle,
        overview: body.Overview !== undefined ? (body.Overview || null) : media.overview,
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
        genresJson: Array.isArray(body.Genres)
          ? JSON.stringify(body.Genres.filter((g) => typeof g === 'string' && g.trim()))
          : media.genresJson,
        tmdbId: nextTmdbId,
        imdbId: nextImdbId,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(mediaItems.id, itemId));

    return c.body(null, 204);
  });

  // Delete a custom Playlist or Collection (BoxSet)
  app.delete('/items/:itemId', requireJellyfinAuth, async (c) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const currentUser = c.get('currentUser')!;
    const db = c.get('db');
    const [list] = await db.select().from(customLists).where(eq(customLists.id, itemId)).limit(1);
    if (!list) return c.json({ error: 'Cannot delete media item' }, 403);
    if (!currentUser.isAdmin && list.ownerUserId !== currentUser.id) {
      return c.json({ error: 'Forbidden' }, 403);
    }
    await db.delete(customLists).where(eq(customLists.id, itemId));
    return c.body(null, 204);
  });
}
