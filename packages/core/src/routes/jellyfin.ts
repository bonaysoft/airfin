import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { canAccessLibrary, extractJellyfinAuth, requireJellyfinAuth, resolveTargetUserId } from '../auth';
import type { JellyfinEnv, JellyfinServerInfo, JellyfinUser } from '../context';
import type { JellyfinDatabase } from '../db';
import {
  formatBaseItemDto,
  formatLibraryViewDto,
  formatMediaSourceInfo,
  formatUserDto,
} from '../dto';
import { generateId } from '../ids';
import { buildTmdbImageUrl } from '../media/tmdb';
import { renderPluginSvg } from '../plugins/artwork';
import {
  customListItems,
  customLists,
  libraries,
  liveTvChannels,
  liveTvPrograms,
  liveTvSources,
  mediaFiles,
  mediaItems,
  mediaSubtitles,
  userPlayback,
  type MediaFileRow,
  type MediaItemRow,
  type MediaSubtitleRow,
  type UserPlaybackRow,
} from '../schema';
import {
  decodeGenreId,
  decodePersonId,
  formatCustomListDto,
  loadCustomListSummaryMap,
  loadExtraFavorites,
  loadUserConfigOverride,
  registerJellyfinExtraRoutes,
  setExtraFavorite,
} from './extras';
import {
  VIRTUAL_LIVETV_VIEW_ID,
  findCurrentProgramsMap,
  formatLiveTvChannelDto,
  formatLiveTvPlaybackInfo,
  parseChannelGroups,
  registerLiveTvRoutes,
} from './livetv';

const AUTO_PLAYED_THRESHOLD = 0.9;
const VIRTUAL_COLLECTIONS_VIEW_ID = 'virtual-collections';
const VIRTUAL_PLAYLISTS_VIEW_ID = 'virtual-playlists';

function formatVirtualCollectionFolderDto(
  id: string,
  name: string,
  collectionType: 'boxsets' | 'playlists' | 'livetv',
  serverId: string,
) {
  return {
    Name: name,
    ServerId: serverId,
    Id: id,
    Type: 'CollectionFolder',
    CollectionType: collectionType,
    IsFolder: true,
    ImageTags: {},
    BackdropImageTags: [],
    UserData: {
      PlaybackPositionTicks: 0,
      PlayCount: 0,
      IsFavorite: false,
      Played: false,
      Key: id,
    },
  };
}

function getServerInfo(server: JellyfinServerInfo, localAddress: string) {
  return {
    LocalAddress: localAddress,
    ServerName: server.name,
    Version: '10.10.0',
    ProductName: 'Airfin',
    Id: server.id,
    StartupWizardCompleted: true,
    OperatingSystem: 'Cloudflare Workers',
    OperatingSystemDisplayName: 'Cloudflare Workers',
    SupportsLibraryMonitor: false,
    WebSocketPortNumber: 443,
    CanSelfRestart: false,
    CanLaunchWebBrowser: false,
    HasPendingRestart: false,
    IsShuttingDown: false,
    HasUpdateAvailable: false,
    CachePath: '/cloudflare/kv',
    LogPath: '/cloudflare/logs',
    InternalMetadataPath: '/cloudflare/d1',
    TranscodingTempPath: '/disabled-directplay-only',
    WebPath: '/web',
    ProgramDataPath: '/cloudflare/d1',
  };
}

function getSubtitleContentType(format: string): string {
  switch (format.toLowerCase()) {
    case 'vtt':
      return 'text/vtt; charset=utf-8';
    case 'ass':
    case 'ssa':
      return 'text/x-ssa; charset=utf-8';
    case 'srt':
      return 'application/x-subrip; charset=utf-8';
    default:
      return 'text/plain; charset=utf-8';
  }
}

const D1_IN_CHUNK_SIZE = 80;

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

async function loadPlaybackMap(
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
      .where(and(eq(userPlayback.userId, userId), inArray(userPlayback.itemId, chunk)));
    for (const r of rows) {
      map.set(r.itemId, r);
    }
  }
  return map;
}

async function loadFilesAndSubtitles(
  db: JellyfinDatabase,
  itemIds: string[],
): Promise<{
  filesByItem: Map<string, MediaFileRow[]>;
  subsByFile: Map<string, MediaSubtitleRow[]>;
}> {
  const filesByItem = new Map<string, MediaFileRow[]>();
  const subsByFile = new Map<string, MediaSubtitleRow[]>();
  if (itemIds.length === 0) return { filesByItem, subsByFile };

  const fileIds: string[] = [];
  for (const chunk of chunkArray(itemIds, D1_IN_CHUNK_SIZE)) {
    const files = await db
      .select()
      .from(mediaFiles)
      .where(inArray(mediaFiles.mediaItemId, chunk));

    for (const f of files) {
      fileIds.push(f.id);
      const list = filesByItem.get(f.mediaItemId) ?? [];
      list.push(f);
      filesByItem.set(f.mediaItemId, list);
    }
  }

  for (const chunk of chunkArray(fileIds, D1_IN_CHUNK_SIZE)) {
    const subs = await db
      .select()
      .from(mediaSubtitles)
      .where(inArray(mediaSubtitles.mediaFileId, chunk))
      .orderBy(asc(mediaSubtitles.fileName));
    for (const s of subs) {
      if (!s.mediaFileId) continue;
      const list = subsByFile.get(s.mediaFileId) ?? [];
      list.push(s);
      subsByFile.set(s.mediaFileId, list);
    }
  }

  return { filesByItem, subsByFile };
}

async function loadUnplayedCountMap(
  db: JellyfinDatabase,
  userId: string,
  items: MediaItemRow[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const seriesIds = items.filter((i) => i.type === 'Series').map((i) => i.id);
  const seasonIds = items.filter((i) => i.type === 'Season').map((i) => i.id);
  if (seriesIds.length === 0 && seasonIds.length === 0) return counts;

  const episodes: Array<{ id: string; seriesId: string | null; seasonId: string | null }> = [];
  for (const chunk of chunkArray(seriesIds, D1_IN_CHUNK_SIZE)) {
    const rows = await db
      .select({ id: mediaItems.id, seriesId: mediaItems.seriesId, seasonId: mediaItems.seasonId })
      .from(mediaItems)
      .where(and(eq(mediaItems.type, 'Episode'), inArray(mediaItems.seriesId, chunk)));
    episodes.push(...rows);
  }
  const seenEpIds = new Set(episodes.map((e) => e.id));
  for (const chunk of chunkArray(seasonIds, D1_IN_CHUNK_SIZE)) {
    const rows = await db
      .select({ id: mediaItems.id, seriesId: mediaItems.seriesId, seasonId: mediaItems.seasonId })
      .from(mediaItems)
      .where(and(eq(mediaItems.type, 'Episode'), inArray(mediaItems.seasonId, chunk)));
    for (const r of rows) {
      if (!seenEpIds.has(r.id)) {
        seenEpIds.add(r.id);
        episodes.push(r);
      }
    }
  }

  if (episodes.length === 0) return counts;
  const pbMap = await loadPlaybackMap(
    db,
    userId,
    episodes.map((e) => e.id),
  );

  for (const id of seriesIds) counts.set(id, 0);
  for (const id of seasonIds) counts.set(id, 0);

  for (const ep of episodes) {
    if (pbMap.get(ep.id)?.isPlayed) continue;
    if (ep.seriesId && counts.has(ep.seriesId)) {
      counts.set(ep.seriesId, (counts.get(ep.seriesId) ?? 0) + 1);
    }
    if (ep.seasonId && counts.has(ep.seasonId)) {
      counts.set(ep.seasonId, (counts.get(ep.seasonId) ?? 0) + 1);
    }
  }
  return counts;
}

async function getPermittedLibraryIds(db: JellyfinDatabase, user: JellyfinUser): Promise<string[]> {
  const allLibs = await db.select().from(libraries);
  const allowed = user.allowedLibraryIds;
  if (allowed === null) return allLibs.map((l) => l.id);
  return allLibs.filter((l) => allowed.includes(l.id)).map((l) => l.id);
}

export function createJellyfinRoutes(): Hono<JellyfinEnv> {
  const app = new Hono<JellyfinEnv>();

  // =========================================================
  // System & Public Endpoints
  // =========================================================

  const localAddress = (c: Context<JellyfinEnv>) =>
    `${new URL(c.req.url).origin}${c.get('basePath')}`;

  app.get('/system/info/public', (c) => {
    const info = getServerInfo(c.get('server'), localAddress(c));
    return c.json({
      LocalAddress: info.LocalAddress,
      ServerName: info.ServerName,
      Version: info.Version,
      ProductName: info.ProductName,
      OperatingSystem: info.OperatingSystem,
      Id: info.Id,
      StartupWizardCompleted: true,
    });
  });

  app.get('/system/ping', (c) => c.text('Airfin'));
  app.post('/system/ping', (c) => c.text('Airfin'));

  app.get('/system/info', requireJellyfinAuth, (c) => {
    return c.json(getServerInfo(c.get('server'), localAddress(c)));
  });

  // Jellyfin Desktop / Web client startup & branding endpoints
  app.get('/users/public', (c) => c.json([]));

  app.get('/branding/configuration', (c) =>
    c.json({
      LoginDisclaimer: '',
      CustomCss: '',
      SplashscreenEnabled: false,
    }),
  );

  app.get('/quickconnect/enabled', (c) => c.json(false));

  app.post('/sessions/capabilities/full', requireJellyfinAuth, (c) => c.body(null, 204));

  // =========================================================
  // Authentication & Users
  // =========================================================

  app.post('/users/authenticatebyname', async (c) => {
    const body = (await c.req.json()) as {
      Username?: string;
      username?: string;
      Pw?: string;
      pw?: string;
      Password?: string;
    };
    const username = (body.Username ?? body.username ?? '').trim();
    const password = body.Pw ?? body.pw ?? body.Password ?? '';

    if (!username || !password) {
      return c.json({ error: 'Username and password are required' }, 400);
    }

    const { clientInfo } = extractJellyfinAuth(c);
    const session = await c
      .get('auth')
      .authenticateByName({ username, password, client: clientInfo });
    if (!session) {
      return c.json({ error: 'Invalid username or password' }, 401);
    }
    const { user, accessToken } = session;

    const serverId = c.get('server').id;
    const configOverride = await loadUserConfigOverride(c.get('db'), user.id);
    return c.json({
      User: formatUserDto(user, serverId, configOverride),
      SessionInfo: {
        Id: accessToken.slice(0, 16),
        UserId: user.id,
        UserName: user.name,
        Client: clientInfo.client ?? 'Unknown',
        DeviceName: clientInfo.device ?? 'Unknown',
        DeviceId: clientInfo.deviceId ?? 'unknown',
        ApplicationVersion: clientInfo.version ?? '1.0.0',
        IsActive: true,
        SupportsRemoteControl: false,
      },
      AccessToken: accessToken,
      ServerId: serverId,
    });
  });

  app.get('/users/me', requireJellyfinAuth, async (c) => {
    const user = c.get('currentUser')!;
    const configOverride = await loadUserConfigOverride(c.get('db'), user.id);
    return c.json(formatUserDto(user, c.get('server').id, configOverride));
  });

  app.get('/users/:userId', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const targetId = resolveTargetUserId(currentUser, c.req.param('userId'));
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const user = await c.get('auth').getUser(targetId);
    if (!user) return c.json({ error: 'User not found' }, 404);

    const configOverride = await loadUserConfigOverride(c.get('db'), user.id);
    return c.json(formatUserDto(user, c.get('server').id, configOverride));
  });


  // =========================================================
  // Libraries & Browsing
  // =========================================================

  const resolveRequestUserId = (c: Context<JellyfinEnv>): string | null => {
    const currentUser = c.get('currentUser')!;
    const reqId = c.req.param('userId') || c.req.query('userId') || c.req.query('UserId') || currentUser.id;
    return resolveTargetUserId(currentUser, reqId);
  };

  const handleGetViews = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const allLibs = await db.select().from(libraries).orderBy(asc(libraries.name));
    const allowed = targetUser.allowedLibraryIds;
    const visibleLibs =
      allowed === null ? allLibs : allLibs.filter((lib) => allowed.includes(lib.id));

    const serverId = c.get('server').id;
    const items: Array<Record<string, unknown>> = visibleLibs.map((lib) =>
      formatLibraryViewDto(lib, serverId),
    );

    const allLists = await db
      .select({ kind: customLists.kind, ownerUserId: customLists.ownerUserId })
      .from(customLists);
    const hasBoxSets = allLists.some((l) => l.kind === 'BoxSet');
    const hasPlaylists = allLists.some(
      (l) => l.kind === 'Playlist' && (l.ownerUserId === targetId || !l.ownerUserId),
    );

    if (hasBoxSets) {
      items.push(
        formatVirtualCollectionFolderDto(
          VIRTUAL_COLLECTIONS_VIEW_ID,
          'Collections',
          'boxsets',
          serverId,
        ),
      );
    }
    if (hasPlaylists) {
      items.push(
        formatVirtualCollectionFolderDto(
          VIRTUAL_PLAYLISTS_VIEW_ID,
          'Playlists',
          'playlists',
          serverId,
        ),
      );
    }

    const liveChannels = await db
      .select({ id: liveTvChannels.id })
      .from(liveTvChannels)
      .limit(1);
    if (liveChannels.length > 0) {
      items.push(
        formatVirtualCollectionFolderDto(
          VIRTUAL_LIVETV_VIEW_ID,
          'Live TV',
          'livetv',
          serverId,
        ),
      );
    }

    return c.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
    });
  };

  app.get('/users/:userId/views', requireJellyfinAuth, handleGetViews);
  app.get('/userviews', requireJellyfinAuth, handleGetViews);

  // Must be registered BEFORE /users/:userId/items/:itemId and /items/:itemId
  const handleGetLatest = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) return c.json([]);

    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const limit = Math.min(100, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 20)));
    const includeTypesParam = c.req.query('IncludeItemTypes') || c.req.query('includeItemTypes');

    const targetLibs = parentId
      ? permittedLibs.includes(parentId)
        ? [parentId]
        : []
      : permittedLibs;
    if (targetLibs.length === 0) return c.json([]);

    const types = includeTypesParam
      ? includeTypesParam.split(',').map((t) => t.trim())
      : ['Movie', 'Series'];

    const rows = await db
      .select()
      .from(mediaItems)
      .where(and(inArray(mediaItems.libraryId, targetLibs), inArray(mediaItems.type, types)))
      .orderBy(desc(mediaItems.dateAdded))
      .limit(limit);

    const playbackMap = await loadPlaybackMap(
      db,
      targetId,
      rows.map((r) => r.id),
    );
    const unplayedMap = await loadUnplayedCountMap(db, targetId, rows);
    const serverId = c.get('server').id;
    const token = c.get('authToken');

    return c.json(
      rows.map((item) =>
        formatBaseItemDto({ basePath: c.get('basePath'),
          item,
          serverId,
          playback: playbackMap.get(item.id),
          unplayedItemCount: unplayedMap.get(item.id),
          token,
        }),
      ),
    );
  };

  app.get('/users/:userId/items/latest', requireJellyfinAuth, handleGetLatest);
  app.get('/items/latest', requireJellyfinAuth, handleGetLatest);

  const handleGetRootFolder = (c: Context<JellyfinEnv>) => {
    const serverId = c.get('server').id;
    return c.json({
      Name: 'Media Folders',
      ServerId: serverId,
      Id: 'root',
      Type: 'AggregateFolder',
      IsFolder: true,
      ImageTags: {},
      BackdropImageTags: [],
    });
  };
  app.get('/users/:userId/items/root', requireJellyfinAuth, handleGetRootFolder);
  app.get('/items/root', requireJellyfinAuth, handleGetRootFolder);

  // Must be registered BEFORE /users/:userId/items/:itemId
  const handleGetResume = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    }

    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(100, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 20)));
    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const mediaTypes = (c.req.query('MediaTypes') || c.req.query('mediaTypes') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    // Airfin only serves video media; non-video resume queries (Audio/Book) return empty
    if (mediaTypes.length > 0 && !mediaTypes.includes('video')) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: startIndex });
    }

    const playRows = await db
      .select({
        playback: userPlayback,
        item: mediaItems,
      })
      .from(userPlayback)
      .innerJoin(mediaItems, eq(userPlayback.itemId, mediaItems.id))
      .where(
        and(
          eq(userPlayback.userId, targetId),
          eq(userPlayback.isPlayed, false),
          inArray(mediaItems.libraryId, permittedLibs),
        ),
      )
      .orderBy(desc(userPlayback.lastPlayedAt));

    const filtered = playRows.filter(
      (r) => r.playback.positionTicks > 0 && (!parentId || r.item.libraryId === parentId),
    );

    const paged = filtered.slice(startIndex, startIndex + limit);
    const seriesIds = Array.from(
      new Set(paged.map((p) => p.item.seriesId).filter((id): id is string => Boolean(id))),
    );
    const seriesMap = new Map<string, string>();
    if (seriesIds.length > 0) {
      const seriesRows = await db
        .select()
        .from(mediaItems)
        .where(inArray(mediaItems.id, seriesIds));
      for (const s of seriesRows) seriesMap.set(s.id, s.title);
    }

    const serverId = c.get('server').id;
    const token = c.get('authToken');

    return c.json({
      Items: paged.map(({ item, playback }) =>
        formatBaseItemDto({ basePath: c.get('basePath'),
          item,
          serverId,
          playback,
          seriesName: item.seriesId ? seriesMap.get(item.seriesId) : undefined,
          token,
        }),
      ),
      TotalRecordCount: filtered.length,
      StartIndex: startIndex,
    });
  };

  app.get('/users/:userId/items/resume', requireJellyfinAuth, handleGetResume);
  app.get('/useritems/resume', requireJellyfinAuth, handleGetResume);

  const handleGetItems = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    }

    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const mediaTypes = (c.req.query('MediaTypes') || c.req.query('mediaTypes') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(200, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 50)));

    if (mediaTypes.length > 0 && !mediaTypes.includes('video')) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: startIndex });
    }

    const recursive =
      (c.req.query('Recursive') || c.req.query('recursive') || '').toLowerCase() === 'true';
    const includeItemTypes = (
      c.req.query('IncludeItemTypes') ||
      c.req.query('includeItemTypes') ||
      ''
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const excludeItemTypes = (
      c.req.query('ExcludeItemTypes') ||
      c.req.query('excludeItemTypes') ||
      ''
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const searchTerm = (c.req.query('SearchTerm') || c.req.query('searchTerm') || '').trim().toLowerCase();
    const filters = (c.req.query('Filters') || c.req.query('filters') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const idsParam = (c.req.query('Ids') || c.req.query('ids') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rawSortBy = c.req.query('SortBy') || c.req.query('sortBy');
    const sortBy = (rawSortBy || 'SortName').toLowerCase();
    const sortOrder = (c.req.query('SortOrder') || c.req.query('sortOrder') || 'Ascending').toLowerCase();

    // Handle ParentId=root (Metadata Manager root tree)
    if (parentId === 'root') {
      return handleGetViews(c);
    }

    // Handle BoxSet / Playlist queries from custom_lists (or virtual Collections/Playlists views)
    const virtualKinds: Array<'BoxSet' | 'Playlist'> | null =
      parentId === VIRTUAL_COLLECTIONS_VIEW_ID
        ? ['BoxSet']
        : parentId === VIRTUAL_PLAYLISTS_VIEW_ID
          ? ['Playlist']
          : includeItemTypes.length > 0 &&
              includeItemTypes.every((t) => t === 'BoxSet' || t === 'Playlist')
            ? (includeItemTypes as Array<'BoxSet' | 'Playlist'>)
            : null;

    if (virtualKinds) {
      const lists = await db
        .select()
        .from(customLists)
        .where(inArray(customLists.kind, virtualKinds))
        .orderBy(asc(customLists.name));

      const visibleLists = lists.filter(
        (l) => l.kind === 'BoxSet' || l.ownerUserId === targetId || !l.ownerUserId,
      );
      const extraFavs = await loadExtraFavorites(db, targetId);
      const wantFavsOnly =
        filters.includes('IsFavorite') ||
        filters.includes('isfavorite') ||
        (c.req.query('IsFavorite') || c.req.query('isFavorite') || '').toLowerCase() === 'true';

      let filteredLists = searchTerm
        ? visibleLists.filter((l) => l.name.toLowerCase().includes(searchTerm))
        : visibleLists;
      if (wantFavsOnly) {
        filteredLists = filteredLists.filter((l) => extraFavs.has(l.id));
      }

      const listIds = filteredLists.map((l) => l.id);
      const summaryMap = new Map<string, { childCount: number; posterPath: string | null; backdropPath: string | null }>();
      for (const chunk of chunkArray(listIds, D1_IN_CHUNK_SIZE)) {
        const chunkMap = await loadCustomListSummaryMap(db, chunk);
        for (const [k, v] of chunkMap.entries()) summaryMap.set(k, v);
      }

      const pagedLists = filteredLists.slice(startIndex, startIndex + limit);
      const serverId = c.get('server').id;
      return c.json({
        Items: pagedLists.map((l) =>
          formatCustomListDto(l, serverId, summaryMap.get(l.id), extraFavs.has(l.id)),
        ),
        TotalRecordCount: filteredLists.length,
        StartIndex: startIndex,
      });
    }

    // Handle ParentId pointing to a custom Playlist or Collection (BoxSet)
    if (parentId) {
      const [customList] = await db
        .select()
        .from(customLists)
        .where(eq(customLists.id, parentId))
        .limit(1);
      if (customList) {
        if (
          customList.kind === 'Playlist' &&
          !targetUser.isAdmin &&
          customList.ownerUserId &&
          customList.ownerUserId !== targetId
        ) {
          return c.json({ error: 'Forbidden' }, 403);
        }

        const entries = await db
          .select({ entry: customListItems, item: mediaItems })
          .from(customListItems)
          .innerJoin(mediaItems, eq(customListItems.itemId, mediaItems.id))
          .where(eq(customListItems.listId, customList.id))
          .orderBy(asc(customListItems.position));

        const visible = entries.filter((e) => permittedLibs.includes(e.item.libraryId));

        if (customList.kind === 'BoxSet') {
          const dir = sortOrder === 'descending' ? -1 : 1;
          const primarySort = rawSortBy ? sortBy.split(',')[0]!.trim() : 'premieredate';
          visible.sort((a, b) => {
            if (primarySort === 'premieredate' || primarySort === 'productionyear') {
              const da = a.item.premiereDate || (a.item.year ? `${a.item.year}-01-01` : '9999-12-31');
              const dbDate = b.item.premiereDate || (b.item.year ? `${b.item.year}-01-01` : '9999-12-31');
              if (da !== dbDate) return da.localeCompare(dbDate) * dir;
              return a.item.sortTitle.localeCompare(b.item.sortTitle) * dir;
            }
            if (primarySort === 'communityrating') {
              return ((a.item.communityRating ?? 0) - (b.item.communityRating ?? 0)) * dir;
            }
            if (primarySort === 'datecreated') {
              return a.item.dateAdded.localeCompare(b.item.dateAdded) * dir;
            }
            return a.item.sortTitle.localeCompare(b.item.sortTitle) * dir;
          });
        }

        const pagedEntries = visible.slice(startIndex, startIndex + limit);
        const pbMap = await loadPlaybackMap(
          db,
          targetId,
          pagedEntries.map((e) => e.item.id),
        );
        const serverId = c.get('server').id;
        const token = c.get('authToken');
        return c.json({
          Items: pagedEntries.map(({ entry, item }) => ({
            ...formatBaseItemDto({ basePath: c.get('basePath'), item, serverId, playback: pbMap.get(item.id), token }),
            ...(customList.kind === 'Playlist' ? { PlaylistItemId: entry.id } : {}),
          })),
          TotalRecordCount: visible.length,
          StartIndex: startIndex,
        });
      }
    }

    let rows = await db
      .select()
      .from(mediaItems)
      .where(inArray(mediaItems.libraryId, permittedLibs));

    if (idsParam.length > 0) {
      const idSet = new Set(idsParam);
      rows = rows.filter((r) => idSet.has(r.id));
    }

    if (parentId) {
      if (recursive) {
        rows = rows.filter(
          (r) => r.libraryId === parentId || r.parentId === parentId || r.seriesId === parentId || r.seasonId === parentId,
        );
      } else {
        rows = rows.filter((r) => r.parentId === parentId);
      }
    } else if (!recursive && includeItemTypes.length === 0 && !searchTerm && idsParam.length === 0) {
      // Top-level default: Movie & Series
      rows = rows.filter((r) => r.type === 'Movie' || r.type === 'Series');
    }

    if (includeItemTypes.length > 0) {
      const set = new Set(includeItemTypes.map((t) => t.toLowerCase()));
      rows = rows.filter((r) => set.has(r.type.toLowerCase()));
    }

    if (excludeItemTypes.length > 0) {
      const set = new Set(excludeItemTypes.map((t) => t.toLowerCase()));
      rows = rows.filter((r) => !set.has(r.type.toLowerCase()));
    }

    if (searchTerm) {
      rows = rows.filter(
        (r) =>
          r.title.toLowerCase().includes(searchTerm) ||
          (r.originalTitle?.toLowerCase().includes(searchTerm) ?? false),
      );
    }

    const genresParam = (c.req.query('Genres') || c.req.query('genres') || '')
      .split('|')
      .flatMap((s) => s.split(','))
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const genreIdsParam = (c.req.query('GenreIds') || c.req.query('genreIds') || '')
      .split(',')
      .map((s) => decodeGenreId(s.trim()))
      .filter((g): g is string => Boolean(g));
    const allGenresFilter = [...genresParam, ...genreIdsParam];

    const personParam = (c.req.query('Person') || c.req.query('person') || '').trim().toLowerCase();
    const rawPersonIds = (c.req.query('PersonIds') || c.req.query('personIds') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const personIdSet = new Set(rawPersonIds.filter((s) => /^\d+$/.test(s)));
    const personNamesFilter = [
      ...(personParam ? [personParam] : []),
      ...rawPersonIds.map((s) => decodePersonId(s)).filter((p): p is string => Boolean(p)),
    ];

    const yearsParam = (c.req.query('Years') || c.req.query('years') || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    const isFavoriteParam = (c.req.query('IsFavorite') || c.req.query('isFavorite') || '').toLowerCase();

    if (allGenresFilter.length > 0) {
      rows = rows.filter((r) => {
        if (!r.genresJson) return false;
        try {
          const itemGenres = (JSON.parse(r.genresJson) as string[]).map((g) => g.toLowerCase());
          return allGenresFilter.some((g) => itemGenres.includes(g));
        } catch {
          return false;
        }
      });
    }

    if (personIdSet.size > 0 || personNamesFilter.length > 0) {
      rows = rows.filter((r) => {
        if (!r.peopleJson) return false;
        try {
          const list = JSON.parse(r.peopleJson) as Array<{
            Id?: string;
            id?: string | number;
            Name?: string;
            name?: string;
          }>;
          return list.some((p) => {
            const pid = String(p.Id ?? p.id ?? '');
            const pname = (p.Name ?? p.name ?? '').toLowerCase();
            return (
              (pid && personIdSet.has(pid)) ||
              (pname && personNamesFilter.includes(pname))
            );
          });
        } catch {
          return false;
        }
      });
    }

    if (yearsParam.length > 0) {
      const yearSet = new Set(yearsParam);
      rows = rows.filter((r) => r.year !== null && yearSet.has(r.year));
    }

    const playbackMap = await loadPlaybackMap(
      db,
      targetId,
      rows.map((r) => r.id),
    );

    if (isFavoriteParam === 'true') {
      rows = rows.filter((r) => Boolean(playbackMap.get(r.id)?.isFavorite));
    } else if (isFavoriteParam === 'false') {
      rows = rows.filter((r) => !playbackMap.get(r.id)?.isFavorite);
    }

    if (filters.length > 0) {
      rows = rows.filter((r) => {
        const pb = playbackMap.get(r.id);
        for (const f of filters) {
          if (f === 'isplayed' && !pb?.isPlayed) return false;
          if (f === 'isunplayed' && pb?.isPlayed) return false;
          if (f === 'isfavorite' && !pb?.isFavorite) return false;
          if (f === 'isresumable' && (!pb || pb.positionTicks <= 0 || pb.isPlayed)) return false;
        }
        return true;
      });
    }

    // Sorting
    const dir = sortOrder === 'descending' ? -1 : 1;
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortBy.includes('datecreated') || sortBy.includes('dateadded')) {
        cmp = a.dateAdded.localeCompare(b.dateAdded);
      } else if (sortBy.includes('premieredate') || sortBy.includes('productionyear')) {
        cmp = (a.year ?? 0) - (b.year ?? 0);
      } else if (sortBy.includes('communityrating')) {
        cmp = (a.communityRating ?? 0) - (b.communityRating ?? 0);
      } else if (sortBy.includes('indexnumber')) {
        cmp = (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) || (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0);
      } else {
        cmp = a.sortTitle.localeCompare(b.sortTitle);
      }
      return cmp * dir;
    });

    const total = rows.length;
    const paged = rows.slice(startIndex, startIndex + limit);
    const unplayedMap = await loadUnplayedCountMap(db, targetId, paged);
    const serverId = c.get('server').id;
    const token = c.get('authToken');

    return c.json({
      Items: paged.map((item) =>
        formatBaseItemDto({ basePath: c.get('basePath'),
          item,
          serverId,
          playback: playbackMap.get(item.id),
          unplayedItemCount: unplayedMap.get(item.id),
          token,
        }),
      ),
      TotalRecordCount: total,
      StartIndex: startIndex,
    });
  };

  app.get('/users/:userId/items', requireJellyfinAuth, handleGetItems);
  app.get('/items', requireJellyfinAuth, handleGetItems);

  app.get('/items/counts', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const db = c.get('db');
    const permittedLibs = await getPermittedLibraryIds(db, currentUser);
    if (permittedLibs.length === 0) {
      return c.json({
        MovieCount: 0,
        SeriesCount: 0,
        EpisodeCount: 0,
        ArtistCount: 0,
        ProgramCount: 0,
        TrailerCount: 0,
        SongCount: 0,
        AlbumCount: 0,
        MusicVideoCount: 0,
        BoxSetCount: 0,
        BookCount: 0,
        ItemCount: 0,
      });
    }
    const allItems = await db
      .select({ type: mediaItems.type })
      .from(mediaItems)
      .where(inArray(mediaItems.libraryId, permittedLibs));

    const boxSets = await db
      .select({ id: customLists.id })
      .from(customLists)
      .where(eq(customLists.kind, 'BoxSet'));

    let movieCount = 0;
    let seriesCount = 0;
    let episodeCount = 0;
    for (const row of allItems) {
      if (row.type === 'Movie') movieCount++;
      else if (row.type === 'Series') seriesCount++;
      else if (row.type === 'Episode') episodeCount++;
    }
    return c.json({
      MovieCount: movieCount,
      SeriesCount: seriesCount,
      EpisodeCount: episodeCount,
      ArtistCount: 0,
      ProgramCount: 0,
      TrailerCount: 0,
      SongCount: 0,
      AlbumCount: 0,
      MusicVideoCount: 0,
      BoxSetCount: boxSets.length,
      BookCount: 0,
      ItemCount: allItems.length,
    });
  });

  const handleGetFilters = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    const parentId = c.req.query('ParentId') || c.req.query('parentId');
    const includeItemTypes = (
      c.req.query('IncludeItemTypes') ||
      c.req.query('includeItemTypes') ||
      ''
    ).toLowerCase();

    if (parentId === VIRTUAL_LIVETV_VIEW_ID || includeItemTypes.includes('tvchannel')) {
      const chRows = await db.select({ groupName: liveTvChannels.groupName }).from(liveTvChannels);
      const groupSet = new Set<string>();
      for (const ch of chRows) {
        for (const g of parseChannelGroups(ch.groupName)) groupSet.add(g);
      }
      const sorted = Array.from(groupSet).sort();
      return c.json({
        Genres: sorted,
        Tags: sorted,
        OfficialRatings: [],
        Years: [],
      });
    }

    const targetLibs = parentId
      ? permittedLibs.includes(parentId)
        ? [parentId]
        : []
      : permittedLibs;

    if (targetLibs.length === 0) {
      return c.json({ Genres: [], Tags: [], OfficialRatings: [], Years: [] });
    }

    const rows = await db
      .select({ genresJson: mediaItems.genresJson, year: mediaItems.year })
      .from(mediaItems)
      .where(inArray(mediaItems.libraryId, targetLibs));

    const genreSet = new Set<string>();
    const yearSet = new Set<number>();
    for (const r of rows) {
      if (r.year) yearSet.add(r.year);
      if (r.genresJson) {
        try {
          for (const g of JSON.parse(r.genresJson) as string[]) {
            if (g) genreSet.add(g);
          }
        } catch {
          // ignore malformed json
        }
      }
    }

    return c.json({
      Genres: Array.from(genreSet).sort(),
      Tags: [],
      OfficialRatings: [],
      Years: Array.from(yearSet).sort((a, b) => b - a),
    });
  };

  app.get('/items/filters', requireJellyfinAuth, handleGetFilters);
  app.get('/items/filters2', requireJellyfinAuth, handleGetFilters);

  const handleGetItemDetail = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);

    // Check if itemId is a virtual Collections / Playlists view
    if (itemId === VIRTUAL_COLLECTIONS_VIEW_ID) {
      return c.json(
        formatVirtualCollectionFolderDto(
          VIRTUAL_COLLECTIONS_VIEW_ID,
          'Collections',
          'boxsets',
          c.get('server').id,
        ),
      );
    }
    if (itemId === VIRTUAL_PLAYLISTS_VIEW_ID) {
      return c.json(
        formatVirtualCollectionFolderDto(
          VIRTUAL_PLAYLISTS_VIEW_ID,
          'Playlists',
          'playlists',
          c.get('server').id,
        ),
      );
    }
    if (itemId === VIRTUAL_LIVETV_VIEW_ID) {
      return c.json(
        formatVirtualCollectionFolderDto(
          VIRTUAL_LIVETV_VIEW_ID,
          'Live TV',
          'livetv',
          c.get('server').id,
        ),
      );
    }

    // Check if itemId is a Live TV channel
    const [liveChannel] = await db
      .select()
      .from(liveTvChannels)
      .where(eq(liveTvChannels.id, itemId))
      .limit(1);
    if (liveChannel) {
      const [extraFavs, curProgMap] = await Promise.all([
        loadExtraFavorites(db, targetId),
        findCurrentProgramsMap(db, [liveChannel]),
      ]);
      return c.json(
        formatLiveTvChannelDto({
          channel: liveChannel,
          serverId: c.get('server').id,
          isFavorite: extraFavs.has(liveChannel.id),
          currentProgram: curProgMap.get(liveChannel.id),
        }),
      );
    }

    // Check if itemId is a library (CollectionFolder)
    const [lib] = await db.select().from(libraries).where(eq(libraries.id, itemId)).limit(1);
    if (lib) {
      if (!canAccessLibrary(targetUser, lib.id)) return c.json({ error: 'Forbidden' }, 403);
      return c.json(formatLibraryViewDto(lib, c.get('server').id));
    }

    // Check if itemId is a custom Playlist or Collection (BoxSet)
    const [customList] = await db
      .select()
      .from(customLists)
      .where(eq(customLists.id, itemId))
      .limit(1);
    if (customList) {
      if (
        customList.kind === 'Playlist' &&
        !targetUser.isAdmin &&
        customList.ownerUserId &&
        customList.ownerUserId !== targetId
      ) {
        return c.json({ error: 'Forbidden' }, 403);
      }
      const summaryMap = await loadCustomListSummaryMap(db, [customList.id]);
      const extraFavs = await loadExtraFavorites(db, targetId);
      return c.json(
        formatCustomListDto(
          customList,
          c.get('server').id,
          summaryMap.get(customList.id),
          extraFavs.has(customList.id),
        ),
      );
    }

    // Check if itemId is a synthetic Genre or Person ID
    const decodedGenre = decodeGenreId(itemId);
    if (decodedGenre) {
      return c.json({
        Name: decodedGenre,
        ServerId: c.get('server').id,
        Id: itemId,
        Type: 'Genre',
      });
    }
    const decodedPerson = decodePersonId(itemId);
    if (decodedPerson) {
      const extraFavs = await loadExtraFavorites(db, targetId);
      return c.json({
        Name: decodedPerson,
        ServerId: c.get('server').id,
        Id: itemId,
        Type: 'Person',
        UserData: {
          PlaybackPositionTicks: 0,
          PlayCount: 0,
          IsFavorite: extraFavs.has(itemId),
          Played: false,
          Key: itemId,
        },
      });
    }

    // Check if itemId is a numeric TMDB Person ID (clicked from Cast & Crew)
    if (/^\d+$/.test(itemId)) {
      const person = await c.get('tmdb').getPerson(Number(itemId));
      const extraFavs = await loadExtraFavorites(db, targetId);
      const tag = person?.profilePath
        ? person.profilePath.replace(/^\//, '').replace(/\.[^.]+$/, '')
        : undefined;
      return c.json({
        Name: person?.name ?? `Person ${itemId}`,
        ServerId: c.get('server').id,
        Id: itemId,
        Type: 'Person',
        Overview: person?.biography,
        PremiereDate: person?.birthday,
        ProductionLocations: person?.placeOfBirth ? [person.placeOfBirth] : [],
        ProviderIds: { Tmdb: itemId },
        ImageTags: tag ? { Primary: tag } : {},
        UserData: {
          PlaybackPositionTicks: 0,
          PlayCount: 0,
          IsFavorite: extraFavs.has(itemId),
          Played: false,
          Key: itemId,
        },
      });
    }

    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) return c.json({ error: 'Item not found' }, 404);
    if (!canAccessLibrary(targetUser, item.libraryId)) return c.json({ error: 'Forbidden' }, 403);

    const playbackMap = await loadPlaybackMap(db, targetId, [item.id]);
    const { filesByItem, subsByFile } = await loadFilesAndSubtitles(db, [item.id]);

    let seriesName: string | undefined;
    let seasonName: string | undefined;
    if (item.seriesId) {
      const [s] = await db.select().from(mediaItems).where(eq(mediaItems.id, item.seriesId)).limit(1);
      seriesName = s?.title;
    }
    if (item.seasonId) {
      const [se] = await db.select().from(mediaItems).where(eq(mediaItems.id, item.seasonId)).limit(1);
      seasonName = se?.title;
    }

    return c.json(
      formatBaseItemDto({ basePath: c.get('basePath'),
        item,
        serverId: c.get('server').id,
        playback: playbackMap.get(item.id),
        files: filesByItem.get(item.id),
        subtitlesByFileId: subsByFile,
        seriesName,
        seasonName,
        token: c.get('authToken'),
      }),
    );
  };

  // Register Preferences, Genres, Persons, Suggestions, Playlists & Collections
  // (before /items/:itemId so /items/suggestions is matched first)
  registerJellyfinExtraRoutes(app);
  registerLiveTvRoutes(app);

  app.get('/users/:userId/items/:itemId', requireJellyfinAuth, handleGetItemDetail);
  app.get('/items/:itemId', requireJellyfinAuth, handleGetItemDetail);

  app.get('/items/:itemId/ancestors', requireJellyfinAuth, async (c) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json([]);
    const db = c.get('db');
    const serverId = c.get('server').id;
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) return c.json([]);

    const ancestors: unknown[] = [];
    if (item.seasonId) {
      const [season] = await db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, item.seasonId))
        .limit(1);
      if (season) ancestors.push(formatBaseItemDto({ basePath: c.get('basePath'), item: season, serverId }));
    }
    if (item.seriesId) {
      const [series] = await db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, item.seriesId))
        .limit(1);
      if (series) ancestors.push(formatBaseItemDto({ basePath: c.get('basePath'), item: series, serverId }));
    }
    const [lib] = await db.select().from(libraries).where(eq(libraries.id, item.libraryId)).limit(1);
    if (lib) ancestors.push(formatLibraryViewDto(lib, serverId));
    return c.json(ancestors);
  });

  app.get('/items/:itemId/similar', requireJellyfinAuth, async (c) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    const limit = Math.min(24, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 12)));
    const db = c.get('db');
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

    const candidates = await db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.libraryId, item.libraryId), eq(mediaItems.type, item.type)))
      .limit(limit + 1);
    const similar = candidates.filter((r) => r.id !== item.id).slice(0, limit);
    const serverId = c.get('server').id;
    const token = c.get('authToken');
    return c.json({
      Items: similar.map((s) => formatBaseItemDto({ basePath: c.get('basePath'), item: s, serverId, token })),
      TotalRecordCount: similar.length,
      StartIndex: 0,
    });
  });

  app.get('/items/:itemId/thememedia', requireJellyfinAuth, (c) =>
    c.json({
      ThemeVideosResult: { Items: [], TotalRecordCount: 0, StartIndex: 0 },
      ThemeSongsResult: { Items: [], TotalRecordCount: 0, StartIndex: 0 },
      SoundtrackSongsResult: { Items: [], TotalRecordCount: 0, StartIndex: 0 },
    }),
  );

  app.get('/items/:itemId/collections', requireJellyfinAuth, async (c) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    const db = c.get('db');
    const rows = await db
      .select({ list: customLists })
      .from(customListItems)
      .innerJoin(customLists, eq(customListItems.listId, customLists.id))
      .where(and(eq(customListItems.itemId, itemId), eq(customLists.kind, 'BoxSet')));
    const summaryMap = await loadCustomListSummaryMap(
      db,
      rows.map((r) => r.list.id),
    );
    const serverId = c.get('server').id;
    return c.json({
      Items: rows.map((r) => formatCustomListDto(r.list, serverId, summaryMap.get(r.list.id))),
      TotalRecordCount: rows.length,
      StartIndex: 0,
    });
  });

  // =========================================================
  // Shows: NextUp, Seasons, Episodes
  // =========================================================

  app.get('/shows/nextup', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const reqUserId = c.req.query('UserId') || c.req.query('userId');
    const targetId = resolveTargetUserId(currentUser, reqUserId);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const targetUser = await c.get('auth').getUser(targetId);
    if (!targetUser) return c.json({ error: 'User not found' }, 404);

    const permittedLibs = await getPermittedLibraryIds(db, targetUser);
    if (permittedLibs.length === 0) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    }

    const seriesIdFilter = c.req.query('SeriesId') || c.req.query('seriesId');
    const limit = Math.min(100, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 20)));

    const allEpisodes = await db
      .select()
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.type, 'Episode'),
          inArray(mediaItems.libraryId, permittedLibs),
          ...(seriesIdFilter ? [eq(mediaItems.seriesId, seriesIdFilter)] : []),
        ),
      );

    if (allEpisodes.length === 0) {
      return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    }

    const playbackMap = await loadPlaybackMap(
      db,
      targetId,
      allEpisodes.map((e) => e.id),
    );

    // Group episodes by seriesId
    const bySeries = new Map<string, MediaItemRow[]>();
    for (const ep of allEpisodes) {
      if (!ep.seriesId) continue;
      const list = bySeries.get(ep.seriesId) ?? [];
      list.push(ep);
      bySeries.set(ep.seriesId, list);
    }

    const candidates: Array<{ episode: MediaItemRow; lastPlayedAt: string }> = [];

    for (const [, eps] of bySeries.entries()) {
      eps.sort(
        (a, b) =>
          (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0) ||
          (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0),
      );

      let latestPlayedIdx = -1;
      let latestPlayedAt = '';
      for (let i = 0; i < eps.length; i++) {
        const pb = playbackMap.get(eps[i]!.id);
        if (pb?.isPlayed) {
          latestPlayedIdx = i;
          if (pb.lastPlayedAt && pb.lastPlayedAt > latestPlayedAt) {
            latestPlayedAt = pb.lastPlayedAt;
          }
        }
      }

      // If seriesIdFilter is explicit and nothing played yet, return first episode
      if (latestPlayedIdx === -1) {
        if (seriesIdFilter && eps[0]) {
          candidates.push({ episode: eps[0], lastPlayedAt: eps[0].dateAdded });
        }
        continue;
      }

      // Find next unplayed episode after latestPlayedIdx
      for (let i = latestPlayedIdx + 1; i < eps.length; i++) {
        const ep = eps[i]!;
        const pb = playbackMap.get(ep.id);
        if (!pb?.isPlayed) {
          candidates.push({ episode: ep, lastPlayedAt: latestPlayedAt });
          break;
        }
      }
    }

    candidates.sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt));
    const paged = candidates.slice(0, limit);

    const seriesIds = Array.from(
      new Set(paged.map((p) => p.episode.seriesId).filter((id): id is string => Boolean(id))),
    );
    const seriesMap = new Map<string, string>();
    if (seriesIds.length > 0) {
      const seriesRows = await db
        .select()
        .from(mediaItems)
        .where(inArray(mediaItems.id, seriesIds));
      for (const s of seriesRows) seriesMap.set(s.id, s.title);
    }

    const serverId = c.get('server').id;
    const token = c.get('authToken');

    return c.json({
      Items: paged.map(({ episode }) =>
        formatBaseItemDto({ basePath: c.get('basePath'),
          item: episode,
          serverId,
          playback: playbackMap.get(episode.id),
          seriesName: episode.seriesId ? seriesMap.get(episode.seriesId) : undefined,
          token,
        }),
      ),
      TotalRecordCount: candidates.length,
      StartIndex: 0,
    });
  });

  app.get('/shows/:seriesId/seasons', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const reqUserId = c.req.query('UserId') || c.req.query('userId');
    const targetId = resolveTargetUserId(currentUser, reqUserId);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const seriesId = c.req.param('seriesId');
    const [series] = await db.select().from(mediaItems).where(eq(mediaItems.id, seriesId)).limit(1);
    if (!series) return c.json({ error: 'Series not found' }, 404);
    if (!canAccessLibrary(currentUser, series.libraryId)) return c.json({ error: 'Forbidden' }, 403);

    const seasons = await db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.seriesId, seriesId), eq(mediaItems.type, 'Season')))
      .orderBy(asc(mediaItems.seasonNumber));

    const allEps = await db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.seriesId, seriesId), eq(mediaItems.type, 'Episode')));
    const epPlaybacks = await loadPlaybackMap(
      db,
      targetId,
      allEps.map((e) => e.id),
    );

    const serverId = c.get('server').id;
    const token = c.get('authToken');

    const items = seasons.map((season) => {
      const seasonEps = allEps.filter((e) => e.seasonId === season.id);
      const unplayedCount = seasonEps.filter((e) => !epPlaybacks.get(e.id)?.isPlayed).length;
      return formatBaseItemDto({ basePath: c.get('basePath'),
        item: season,
        serverId,
        seriesName: series.title,
        unplayedItemCount: unplayedCount,
        token,
      });
    });

    return c.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
    });
  });

  app.get('/shows/:seriesId/episodes', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const reqUserId = c.req.query('UserId') || c.req.query('userId');
    const targetId = resolveTargetUserId(currentUser, reqUserId);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const db = c.get('db');
    const seriesId = c.req.param('seriesId');
    const [series] = await db.select().from(mediaItems).where(eq(mediaItems.id, seriesId)).limit(1);
    if (!series) return c.json({ error: 'Series not found' }, 404);
    if (!canAccessLibrary(currentUser, series.libraryId)) return c.json({ error: 'Forbidden' }, 403);

    const seasonId = c.req.query('SeasonId') || c.req.query('seasonId');
    const seasonNumParam = c.req.query('Season') || c.req.query('season');
    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(200, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 100)));

    let episodes = await db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.seriesId, seriesId), eq(mediaItems.type, 'Episode')))
      .orderBy(asc(mediaItems.seasonNumber), asc(mediaItems.episodeNumber));

    if (seasonId) {
      episodes = episodes.filter((e) => e.seasonId === seasonId);
    }
    if (seasonNumParam !== undefined && seasonNumParam !== '') {
      const sNum = Number(seasonNumParam);
      if (Number.isFinite(sNum)) {
        episodes = episodes.filter((e) => e.seasonNumber === sNum);
      }
    }

    const total = episodes.length;
    const paged = episodes.slice(startIndex, startIndex + limit);
    const playbackMap = await loadPlaybackMap(
      db,
      targetId,
      paged.map((e) => e.id),
    );
    const { filesByItem, subsByFile } = await loadFilesAndSubtitles(
      db,
      paged.map((e) => e.id),
    );

    const serverId = c.get('server').id;
    const token = c.get('authToken');

    return c.json({
      Items: paged.map((ep) =>
        formatBaseItemDto({ basePath: c.get('basePath'),
          item: ep,
          serverId,
          playback: playbackMap.get(ep.id),
          files: filesByItem.get(ep.id),
          subtitlesByFileId: subsByFile,
          seriesName: series.title,
          token,
        }),
      ),
      TotalRecordCount: total,
      StartIndex: startIndex,
    });
  });

  // =========================================================
  // Images (302 Redirect to TMDB CDN)
  // =========================================================

  const handleImageRedirect = async (c: Context<JellyfinEnv>) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const imageType = (c.req.param('imageType') || 'Primary').toLowerCase();
    const maxWidth = Number(c.req.query('maxWidth') || c.req.query('width') || 0);

    const db = c.get('db');
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    let imagePath: string | null = null;
    if (!item) {
      // Check if itemId is a Collection (BoxSet) or Playlist
      const [customList] = await db
        .select()
        .from(customLists)
        .where(eq(customLists.id, itemId))
        .limit(1);
      if (customList) {
        const directPath =
          imageType === 'backdrop'
            ? customList.backdropPath
            : imageType === 'thumb'
              ? (customList.backdropPath ?? customList.posterPath)
              : customList.posterPath;
        if (directPath) {
          imagePath = directPath;
        } else {
          const summaryMap = await loadCustomListSummaryMap(db, [customList.id]);
          const summary = summaryMap.get(customList.id);
          imagePath =
            imageType === 'backdrop'
              ? (summary?.backdropPath ?? summary?.posterPath ?? null)
              : imageType === 'thumb'
                ? (summary?.backdropPath ?? summary?.posterPath ?? null)
                : (summary?.posterPath ?? summary?.backdropPath ?? null);
        }
      } else if (/^\d+$/.test(itemId)) {
        // Support Cast & Crew person avatar redirect via TMDB Person ID
        const tag = c.req.query('tag') || c.req.query('Tag') || '';
        let profilePath: string | null = null;
        if (tag && !tag.startsWith('tmdb-')) {
          profilePath = `/${tag}.jpg`;
        } else {
          profilePath = await c.get('tmdb').getPersonProfilePath(Number(itemId));
        }
        if (profilePath) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: buildTmdbImageUrl(profilePath, 'w342'),
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return c.json({ error: 'Item not found' }, 404);
      } else {
        // Check if itemId is a Live TV channel (logoUrl) or EPG program (iconUrl)
        const [liveCh] = await db
          .select({ logoUrl: liveTvChannels.logoUrl })
          .from(liveTvChannels)
          .where(eq(liveTvChannels.id, itemId))
          .limit(1);
        if (liveCh?.logoUrl) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: liveCh.logoUrl,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        const [liveProg] = await db
          .select({ iconUrl: liveTvPrograms.iconUrl })
          .from(liveTvPrograms)
          .where(eq(liveTvPrograms.id, itemId))
          .limit(1);
        if (liveProg?.iconUrl) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: liveProg.iconUrl,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        return c.json({ error: 'Item not found' }, 404);
      }
    } else {
      // Allow artwork plugins (e.g. Fanart.tv) to supply Logo / ClearArt / Banner / Thumb
      if (['logo', 'clearart', 'banner', 'thumb'].includes(imageType)) {
        const pluginUrl = await c
          .get('plugins')
          .resolvePluginImageUrl(db, c.get('tmdb'), item, imageType);
        if (pluginUrl) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: pluginUrl,
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
        if (imageType !== 'thumb') {
          return c.json({ error: 'Image not available' }, 404);
        }
      }
      if (imageType === 'backdrop') {
        imagePath = item.backdropPath;
      } else if (imageType === 'thumb') {
        imagePath = item.stillPath ?? item.backdropPath ?? item.posterPath;
      } else {
        imagePath = item.type === 'Episode' ? (item.stillPath ?? item.posterPath) : item.posterPath;
      }
    }

    if (!imagePath) {
      return c.json({ error: 'Image not available' }, 404);
    }

    let size: 'w342' | 'w500' | 'w780' | 'w1280' | 'original' =
      imageType === 'backdrop' ? 'w1280' : 'w780';
    if (maxWidth > 0 && maxWidth <= 342) size = 'w342';
    else if (maxWidth > 342 && maxWidth <= 500) size = 'w500';
    else if (maxWidth > 500 && maxWidth <= 780) size = 'w780';
    else if (maxWidth > 780 && maxWidth <= 1280) size = 'w1280';

    const targetUrl = buildTmdbImageUrl(imagePath, size);
    return new Response(null, {
      status: 302,
      headers: {
        Location: targetUrl,
        'Cache-Control': 'public, max-age=86400',
      },
    });
  };

  app.get('/items/:itemId/images/:imageType', handleImageRedirect);
  app.get('/items/:itemId/images/:imageType/:imageIndex', handleImageRedirect);

  // =========================================================
  // PlaybackInfo, 302 Direct Stream & External Subtitles
  // =========================================================

  const handlePlaybackInfo = async (c: Context<JellyfinEnv>) => {
    const currentUser = c.get('currentUser')!;
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const db = c.get('db');

    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) {
      const [liveCh] = await db
        .select()
        .from(liveTvChannels)
        .where(eq(liveTvChannels.id, itemId))
        .limit(1);
      if (liveCh) {
        return c.json(formatLiveTvPlaybackInfo(c.get('basePath'), liveCh, c.get('authToken')));
      }
      return c.json({ error: 'Item not found' }, 404);
    }
    if (!canAccessLibrary(currentUser, item.libraryId)) return c.json({ error: 'Forbidden' }, 403);

    const { filesByItem, subsByFile } = await loadFilesAndSubtitles(db, [item.id]);
    const files = filesByItem.get(item.id) ?? [];
    const token = c.get('authToken');

    return c.json({
      MediaSources: files.map((f, idx) =>
        formatMediaSourceInfo(
          c.get('basePath'),
          item,
          f,
          subsByFile.get(f.id) ?? [],
          token,
          idx === 0 ? item.id : f.id,
        ),
      ),
      PlaySessionId: generateId(),
    });
  };

  app.post('/items/:itemId/playbackinfo', requireJellyfinAuth, handlePlaybackInfo);
  app.get('/items/:itemId/playbackinfo', requireJellyfinAuth, handlePlaybackInfo);

  // Pure 302 DirectPlay stream redirect (never proxies video traffic)
  const handleVideoStreamRedirect = async (c: Context<JellyfinEnv>) => {
    const currentUser = c.get('currentUser')!;
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const mediaSourceId = c.req.query('MediaSourceId') || c.req.query('mediaSourceId');
    const db = c.get('db');

    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) {
      const [liveCh] = await db
        .select()
        .from(liveTvChannels)
        .where(eq(liveTvChannels.id, itemId))
        .limit(1);
      if (liveCh) {
        return new Response(null, {
          status: 302,
          headers: {
            Location: liveCh.streamUrl,
            'Cache-Control': 'no-store',
          },
        });
      }
      return c.json({ error: 'Item not found' }, 404);
    }
    if (!canAccessLibrary(currentUser, item.libraryId)) return c.json({ error: 'Forbidden' }, 403);

    const files = await db
      .select()
      .from(mediaFiles)
      .where(eq(mediaFiles.mediaItemId, item.id));

    const targetFile = mediaSourceId
      ? files.find((f) => f.id === mediaSourceId) ?? files[0]
      : files[0];

    if (!targetFile) {
      return c.json({ error: 'No media file attached to this item' }, 404);
    }

    const provider = c.get('storage').get(targetFile.storageId);
    if (!provider) {
      return c.json({ error: `Storage provider '${targetFile.storageId}' not configured` }, 500);
    }

    const target = await provider.getPlayTarget(targetFile.remoteId);

    if (target.mode === 'redirect') {
      return new Response(null, {
        status: 302,
        headers: {
          Location: target.url,
          'Cache-Control': 'no-store',
        },
      });
    }

    const upstreamHeaders = new Headers(target.headers ?? {});
    for (const key of ['range', 'if-range', 'if-none-match', 'if-modified-since']) {
      const val = c.req.header(key);
      if (val) upstreamHeaders.set(key, val);
    }

    const method = c.req.method.toUpperCase() === 'HEAD' ? 'HEAD' : 'GET';
    const upstream = await globalThis.fetch(target.url, {
      method,
      headers: upstreamHeaders,
    });

    const respHeaders = new Headers();
    for (const key of [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'etag',
      'last-modified',
    ]) {
      const val = upstream.headers.get(key);
      if (val) respHeaders.set(key, val);
    }
    if (!respHeaders.has('accept-ranges')) {
      respHeaders.set('accept-ranges', 'bytes');
    }
    respHeaders.set('cache-control', 'no-store');

    return new Response(method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  };

  app.on(['GET', 'HEAD'], '/videos/:itemId/stream', requireJellyfinAuth, handleVideoStreamRedirect);
  app.on(['GET', 'HEAD'], '/videos/:itemId/:streamSegment', requireJellyfinAuth, async (c, next) => {
    const seg = c.req.param('streamSegment');
    if (/^stream(?:\.[a-z0-9]+)?$/i.test(seg)) {
      return handleVideoStreamRedirect(c);
    }
    return next();
  });

  // External subtitles endpoint: /Videos/:itemId/:sourceId/Subtitles/:index/Stream.:format
  app.get(
    '/videos/:itemId/:sourceId/subtitles/:index/:streamFormat',
    requireJellyfinAuth,
    async (c) => {
      const currentUser = c.get('currentUser')!;
      const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
      const sourceId = c.req.param('sourceId');
      const indexParam = Number(c.req.param('index'));
      const streamFormat = c.req.param('streamFormat');

      const formatMatch = streamFormat.match(/^stream\.([a-z0-9]+)$/i);
      if (!formatMatch?.[1]) {
        return c.json({ error: 'Invalid subtitle stream format' }, 400);
      }

      const db = c.get('db');
      const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
      if (!item) return c.json({ error: 'Item not found' }, 404);
      if (!canAccessLibrary(currentUser, item.libraryId)) return c.json({ error: 'Forbidden' }, 403);

      let subs = await db
        .select()
        .from(mediaSubtitles)
        .where(eq(mediaSubtitles.mediaFileId, sourceId))
        .orderBy(asc(mediaSubtitles.fileName));

      if (subs.length === 0 && sourceId === item.id) {
        subs = await db
          .select()
          .from(mediaSubtitles)
          .where(eq(mediaSubtitles.mediaItemId, item.id))
          .orderBy(asc(mediaSubtitles.fileName));
      }

      // Stream indices for external subtitles start at 2 (0=Video, 1=Audio)
      const subIdx = indexParam >= 2 ? indexParam - 2 : indexParam;
      const sub = subs[subIdx];
      if (!sub) {
        return c.json({ error: 'Subtitle stream not found' }, 404);
      }

      const provider = c.get('storage').get(sub.storageId);
      if (!provider) {
        return c.json({ error: `Storage provider '${sub.storageId}' not configured` }, 500);
      }

      const content = await provider.readSmallFile(sub.remoteId);
      return new Response(content, {
        status: 200,
        headers: {
          'Content-Type': getSubtitleContentType(formatMatch[1]),
          'Cache-Control': 'public, max-age=3600',
        },
      });
    },
  );

  // =========================================================
  // Playback Progress & Played State
  // =========================================================

  async function upsertPlaybackProgress(
    db: JellyfinDatabase,
    userId: string,
    itemId: string,
    positionTicks: number,
    isStopped: boolean,
  ): Promise<void> {
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) return;

    const now = new Date().toISOString();
    const [existing] = await db
      .select()
      .from(userPlayback)
      .where(and(eq(userPlayback.userId, userId), eq(userPlayback.itemId, itemId)))
      .limit(1);

    const runtime = item.runtimeTicks ?? 0;
    const reachedAutoPlayed =
      runtime > 0 && positionTicks > 0 && positionTicks / runtime >= AUTO_PLAYED_THRESHOLD;

    let isPlayed = existing?.isPlayed ?? false;
    let playCount = existing?.playCount ?? 0;
    let savedPosition = Math.max(0, Math.floor(positionTicks));

    if (reachedAutoPlayed) {
      if (!isPlayed || isStopped) {
        playCount = Math.max(1, playCount + (isStopped ? 1 : 0));
      }
      isPlayed = true;
      if (isStopped) {
        savedPosition = 0;
      }
    }

    if (existing) {
      await db
        .update(userPlayback)
        .set({
          positionTicks: savedPosition,
          isPlayed,
          playCount,
          lastPlayedAt: now,
          updatedAt: now,
        })
        .where(and(eq(userPlayback.userId, userId), eq(userPlayback.itemId, itemId)));
    } else {
      await db.insert(userPlayback).values({
        userId,
        itemId,
        positionTicks: savedPosition,
        isPlayed,
        playCount,
        lastPlayedAt: now,
        updatedAt: now,
      });
    }
  }

  app.post('/sessions/playing', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const body = (await c.req.json().catch(() => ({}))) as {
      ItemId?: string;
      PositionTicks?: number;
    };
    if (body.ItemId) {
      const db = c.get('db');
      await upsertPlaybackProgress(db, currentUser.id, body.ItemId, body.PositionTicks ?? 0, false);
      const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, body.ItemId)).limit(1);
      if (item) {
        const clientInfo = c.get('clientInfo');
        await c.get('plugins').dispatchPlaybackStarted(db, c.get('tmdb'), {
          user: currentUser,
          item,
          positionTicks: body.PositionTicks ?? 0,
          runtimeTicks: item.runtimeTicks ?? 0,
          client: clientInfo?.client,
          deviceName: clientInfo?.device,
        });
      }
    }
    return c.body(null, 204);
  });

  app.post('/sessions/playing/progress', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const body = (await c.req.json().catch(() => ({}))) as {
      ItemId?: string;
      PositionTicks?: number;
    };
    if (body.ItemId) {
      await upsertPlaybackProgress(
        c.get('db'),
        currentUser.id,
        body.ItemId,
        body.PositionTicks ?? 0,
        false,
      );
    }
    return c.body(null, 204);
  });

  app.post('/sessions/playing/stopped', requireJellyfinAuth, async (c) => {
    const currentUser = c.get('currentUser')!;
    const body = (await c.req.json().catch(() => ({}))) as {
      ItemId?: string;
      PositionTicks?: number;
    };
    if (body.ItemId) {
      const db = c.get('db');
      const pos = body.PositionTicks ?? 0;
      await upsertPlaybackProgress(db, currentUser.id, body.ItemId, pos, true);
      const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, body.ItemId)).limit(1);
      if (item) {
        const runtime = item.runtimeTicks ?? 0;
        const completed = runtime > 0 && pos / runtime >= AUTO_PLAYED_THRESHOLD;
        const clientInfo = c.get('clientInfo');
        await c.get('plugins').dispatchPlaybackStopped(db, c.get('tmdb'), {
          user: currentUser,
          item,
          positionTicks: pos,
          runtimeTicks: runtime,
          completed,
          client: clientInfo?.client,
          deviceName: clientInfo?.device,
        });
      }
    }
    return c.body(null, 204);
  });

  const handleMarkPlayed = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const db = c.get('db');
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) return c.json({ error: 'Item not found' }, 404);

    const now = new Date().toISOString();
    const [existing] = await db
      .select()
      .from(userPlayback)
      .where(and(eq(userPlayback.userId, targetId), eq(userPlayback.itemId, itemId)))
      .limit(1);

    const playCount = (existing?.playCount ?? 0) + 1;
    const isFavorite = existing?.isFavorite ?? false;
    if (existing) {
      await db
        .update(userPlayback)
        .set({
          positionTicks: 0,
          isPlayed: true,
          playCount,
          lastPlayedAt: now,
          updatedAt: now,
        })
        .where(and(eq(userPlayback.userId, targetId), eq(userPlayback.itemId, itemId)));
    } else {
      await db.insert(userPlayback).values({
        userId: targetId,
        itemId,
        positionTicks: 0,
        isPlayed: true,
        isFavorite: false,
        playCount,
        lastPlayedAt: now,
        updatedAt: now,
      });
    }

    const targetUser = await c.get('auth').getUser(targetId);
    if (targetUser) {
      await c.get('plugins').dispatchItemPlayed(db, c.get('tmdb'), {
        user: targetUser,
        item,
        positionTicks: item.runtimeTicks ?? 0,
        runtimeTicks: item.runtimeTicks ?? 0,
        completed: true,
      });
    }

    return c.json({
      PlaybackPositionTicks: 0,
      PlayCount: playCount,
      IsFavorite: isFavorite,
      Played: true,
      LastPlayedDate: now,
      Key: itemId,
    });
  };

  const handleUnmarkPlayed = async (c: Context<JellyfinEnv>) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const db = c.get('db');
    const now = new Date().toISOString();

    const [existing] = await db
      .select()
      .from(userPlayback)
      .where(and(eq(userPlayback.userId, targetId), eq(userPlayback.itemId, itemId)))
      .limit(1);

    if (existing) {
      await db
        .update(userPlayback)
        .set({
          positionTicks: 0,
          isPlayed: false,
          updatedAt: now,
        })
        .where(and(eq(userPlayback.userId, targetId), eq(userPlayback.itemId, itemId)));
    }

    return c.json({
      PlaybackPositionTicks: 0,
      PlayCount: existing?.playCount ?? 0,
      IsFavorite: existing?.isFavorite ?? false,
      Played: false,
      Key: itemId,
    });
  };

  app.post('/users/:userId/playeditems/:itemId', requireJellyfinAuth, handleMarkPlayed);
  app.post('/userplayeditems/:itemId', requireJellyfinAuth, handleMarkPlayed);
  app.delete('/users/:userId/playeditems/:itemId', requireJellyfinAuth, handleUnmarkPlayed);
  app.delete('/userplayeditems/:itemId', requireJellyfinAuth, handleUnmarkPlayed);

  // Favorites (Add / Remove)
  const setFavoriteState = async (c: Context<JellyfinEnv>, isFavorite: boolean) => {
    const targetId = resolveRequestUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);

    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Item not found' }, 404);
    const db = c.get('db');
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) {
      // Support favoriting Collections (BoxSets), Playlists, and Persons
      const [customList] = await db
        .select({ id: customLists.id })
        .from(customLists)
        .where(eq(customLists.id, itemId))
        .limit(1);
      const [liveCh] = !customList
        ? await db
            .select({ id: liveTvChannels.id })
            .from(liveTvChannels)
            .where(eq(liveTvChannels.id, itemId))
            .limit(1)
        : [undefined];
      const isPersonId = /^\d+$/.test(itemId) || Boolean(decodePersonId(itemId));
      if (!customList && !liveCh && !isPersonId) {
        return c.json({ error: 'Item not found' }, 404);
      }
      await setExtraFavorite(db, targetId, itemId, isFavorite);
      return c.json({
        PlaybackPositionTicks: 0,
        PlayCount: 0,
        IsFavorite: isFavorite,
        Played: false,
        Key: itemId,
      });
    }

    const now = new Date().toISOString();
    const [existing] = await db
      .select()
      .from(userPlayback)
      .where(and(eq(userPlayback.userId, targetId), eq(userPlayback.itemId, itemId)))
      .limit(1);

    if (existing) {
      await db
        .update(userPlayback)
        .set({ isFavorite, updatedAt: now })
        .where(and(eq(userPlayback.userId, targetId), eq(userPlayback.itemId, itemId)));
    } else {
      await db.insert(userPlayback).values({
        userId: targetId,
        itemId,
        positionTicks: 0,
        isPlayed: false,
        isFavorite,
        playCount: 0,
        lastPlayedAt: null,
        updatedAt: now,
      });
    }

    return c.json({
      PlaybackPositionTicks: existing?.positionTicks ?? 0,
      PlayCount: existing?.playCount ?? 0,
      IsFavorite: isFavorite,
      Played: existing?.isPlayed ?? false,
      ...(existing?.lastPlayedAt ? { LastPlayedDate: existing.lastPlayedAt } : {}),
      Key: itemId,
    });
  };

  app.post('/users/:userId/favoriteitems/:itemId', requireJellyfinAuth, (c) => setFavoriteState(c, true));
  app.post('/userfavoriteitems/:itemId', requireJellyfinAuth, (c) => setFavoriteState(c, true));
  app.delete('/users/:userId/favoriteitems/:itemId', requireJellyfinAuth, (c) => setFavoriteState(c, false));
  app.delete('/userfavoriteitems/:itemId', requireJellyfinAuth, (c) => setFavoriteState(c, false));

  // Logout & Change Password
  app.post('/sessions/logout', requireJellyfinAuth, async (c) => {
    const token = c.get('authToken');
    const auth = c.get('auth');
    if (token && auth.logout) {
      await auth.logout(token);
    }
    return c.body(null, 204);
  });


  // =========================================================
  // Dashboard Admin Management (Users, Libraries, Devices, Sessions)
  // =========================================================

  const requireAdminUser = (c: Context<JellyfinEnv>): JellyfinUser | null => {
    const u = c.get('currentUser');
    return u && u.isAdmin ? u : null;
  };


  // List libraries (Dashboard -> Libraries)
  app.get('/library/virtualfolders', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const allLibs = await db.select().from(libraries).orderBy(asc(libraries.name));
    return c.json(
      allLibs.map((lib) => ({
        Name: lib.name,
        Locations: [`${lib.storageId}://${lib.rootFolderId}`],
        CollectionType: lib.collectionType,
        ItemId: lib.id,
        RefreshStatus: 'Idle',
        LibraryOptions: {
          EnablePhotos: false,
          EnableRealtimeMonitor: false,
          PathInfos: [{ Path: `${lib.storageId}://${lib.rootFolderId}` }],
        },
      })),
    );
  });

  // Media folders (Dashboard -> Users -> Access library checkboxes)
  app.get('/library/mediafolders', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');
    const allLibs = await db.select().from(libraries).orderBy(asc(libraries.name));
    const serverId = c.get('server').id;
    const items = allLibs.map((lib) => formatLibraryViewDto(lib, serverId));
    return c.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
    });
  });


  // =========================================================
  // Jellyfin 10.10+ / 12.x Auxiliary Endpoints
  // (Required by jellyfin-web & Jellyfin Desktop)
  // =========================================================

  app.get('/syncplay/list', requireJellyfinAuth, (c) => c.json([]));
  const formatPackageInfo = (
    p: {
      id: string;
      name: string;
      version: string;
      category: string;
      description: string;
    },
    baseUrl: string,
  ) => ({
    name: p.name,
    description: p.description,
    overview: p.description,
    owner: 'Airfin',
    category: p.category,
    guid: p.id,
    imageUrl: `${baseUrl}/Plugins/${encodeURIComponent(p.id)}/${encodeURIComponent(p.version)}/Image`,
    versions: [
      {
        version: p.version,
        VersionNumber: p.version,
        changelog: 'Built-in Airfin plugin',
        targetAbi: '10.10.0.0',
      },
    ],
  });

  app.get('/plugins', requireJellyfinAuth, async (c) => {
    const states = await c.get('plugins').listStates(c.get('db'));
    return c.json(
      states
        .filter((p) => p.installed)
        .map((p) => ({
          Name: p.name,
          Version: p.version,
          Description: p.description,
          Id: p.id,
          CanUninstall: true,
          HasImage: true,
          Status: p.enabled ? 'Active' : 'Disabled',
        })),
    );
  });

  app.get('/plugins/:pluginId/:version/image', (c) => {
    const pluginId = c.req.param('pluginId');
    const plugin = c.get('plugins').get(pluginId);
    if (!plugin) return c.json({ error: 'Plugin not found' }, 404);
    const svg = renderPluginSvg(plugin.id, plugin.name, plugin.category);
    return new Response(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      },
    });
  });

  app.get('/packages', requireJellyfinAuth, async (c) => {
    const states = await c.get('plugins').listStates(c.get('db'));
    return c.json(states.map((p) => formatPackageInfo(p, localAddress(c))));
  });

  app.get('/packages/:name', requireJellyfinAuth, async (c) => {
    const name = c.req.param('name');
    const states = await c.get('plugins').listStates(c.get('db'));
    const plugin = states.find(
      (p) => p.name.toLowerCase() === name.toLowerCase() || p.id.toLowerCase() === name.toLowerCase(),
    );
    if (!plugin) return c.json({ error: 'Package not found' }, 404);
    return c.json(formatPackageInfo(plugin, localAddress(c)));
  });

  app.post('/packages/installed/:name', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const name = c.req.param('name');
    const states = await c.get('plugins').listStates(c.get('db'));
    const plugin = states.find(
      (p) => p.name.toLowerCase() === name.toLowerCase() || p.id.toLowerCase() === name.toLowerCase(),
    );
    if (!plugin) return c.json({ error: 'Package not found' }, 404);
    await c.get('plugins').updateState(c.get('db'), plugin.id, { installed: true, enabled: true });
    return c.body(null, 204);
  });

  app.post('/plugins/:pluginId/:version/enable', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const pluginId = c.req.param('pluginId');
    const updated = await c.get('plugins').updateState(c.get('db'), pluginId, { enabled: true });
    if (!updated) return c.json({ error: 'Plugin not found' }, 404);
    return c.body(null, 204);
  });

  app.post('/plugins/:pluginId/:version/disable', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const pluginId = c.req.param('pluginId');
    const updated = await c.get('plugins').updateState(c.get('db'), pluginId, { enabled: false });
    if (!updated) return c.json({ error: 'Plugin not found' }, 404);
    return c.body(null, 204);
  });

  app.delete('/plugins/:pluginId/:version', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const pluginId = c.req.param('pluginId');
    const updated = await c
      .get('plugins')
      .updateState(c.get('db'), pluginId, { installed: false, enabled: false });
    if (!updated) return c.json({ error: 'Plugin not found' }, 404);
    return c.body(null, 204);
  });

  app.get('/plugins/:pluginId/configuration', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const pluginId = c.req.param('pluginId');
    const states = await c.get('plugins').listStates(c.get('db'));
    const plugin = states.find((p) => p.id === pluginId);
    if (!plugin) return c.json({ error: 'Plugin not found' }, 404);
    return c.json(plugin.config);
  });

  app.post('/plugins/:pluginId/configuration', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const pluginId = c.req.param('pluginId');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = await c.get('plugins').updateState(c.get('db'), pluginId, { config: body });
    if (!updated) return c.json({ error: 'Plugin not found' }, 404);
    return c.body(null, 204);
  });

  app.post('/plugins/:pluginId/run', requireJellyfinAuth, async (c) => {
    if (!requireAdminUser(c)) return c.json({ error: 'Forbidden' }, 403);
    const pluginId = c.req.param('pluginId');
    const body = (await c.req.json().catch(() => ({}))) as { backfill?: boolean };
    const result = await c
      .get('plugins')
      .runPlugin(c.get('db'), c.get('tmdb'), pluginId, { backfill: body.backfill });
    if (!result) return c.json({ error: 'Plugin not found' }, 404);
    return c.json({ ok: true, result });
  });
  app.get('/system/logs', requireJellyfinAuth, (c) => c.json([]));
  app.get('/backup', requireJellyfinAuth, (c) => c.json([]));
  app.get('/auth/providers', requireJellyfinAuth, (c) =>
    c.json([{ Name: 'Airfin', Id: 'Airfin.AuthProvider' }]),
  );
  app.get('/auth/passwordresetproviders', requireJellyfinAuth, (c) => c.json([]));
  app.get('/channels', requireJellyfinAuth, (c) =>
    c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 }),
  );
  app.get('/users/:userId/items/:itemId/intros', requireJellyfinAuth, (c) =>
    c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 }),
  );
  app.get('/items/:itemId/intros', requireJellyfinAuth, (c) =>
    c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 }),
  );

  // Server Configuration & named configuration sections (prevents Dashboard spinners)
  app.get('/system/configuration', requireJellyfinAuth, (c) => {
    const server = c.get('server');
    return c.json({
      ServerName: server.name,
      UICulture: server.language,
      QuickConnectAvailable: false,
      EnableMetrics: false,
      EnableFolderView: false,
      EnableGroupingIntoCollections: false,
      DisplaySpecialsWithinSeasons: true,
      EnableExternalContentInSuggestions: false,
      ImageExtractionTimeoutMs: 0,
      MetadataOptions: [],
      LibraryScanFanoutConcurrency: 1,
      ParallelImageEncodingLimit: 1,
      CastReceiverApplications: [],
      TrickplayOptions: { EnableHwAcceleration: false, EnableHwEncoding: false },
    });
  });


  app.post('/system/configuration/:key', requireJellyfinAuth, (c) => {
    const currentUser = c.get('currentUser')!;
    if (!currentUser.isAdmin) return c.json({ error: 'Admin privileges required' }, 403);
    const key = c.req.param('key') || 'unknown';
    return c.json(
      { error: `Configuration section '${key}' is not supported in Airfin.` },
      501,
    );
  });

  app.get('/system/configuration/:key', requireJellyfinAuth, async (c) => {
    const key = (c.req.param('key') || '').toLowerCase();
    if (key === 'network') {
      return c.json({
        BaseUrl: c.get('basePath'),
        EnableHttps: false,
        EnableIPv4: true,
        EnableIPv6: false,
        EnableRemoteAccess: true,
      });
    }
    if (key === 'branding') {
      return c.json({ LoginDisclaimer: '', CustomCss: '', SplashscreenEnabled: false });
    }
    if (key === 'encoding') {
      return c.json({
        HardwareAccelerationType: 'none',
        EnableHardwareEncoding: false,
        EnableThrottling: false,
        EnableSegmentDeletion: false,
      });
    }
    if (key === 'livetv') {
      const sources = await c
        .get('db')
        .select()
        .from(liveTvSources)
        .orderBy(asc(liveTvSources.createdAt));
      return c.json({
        TunerHosts: sources
          .filter((s) => s.kind === 'm3u')
          .map((s) => ({
            Id: s.id,
            Url: s.url,
            Type: 'm3u',
            FriendlyName: s.name,
            UserAgent: s.userAgent ?? undefined,
            AllowHWTranscoding: false,
            TunerCount: 0,
          })),
        ListingProviders: sources
          .filter((s) => s.kind === 'xmltv')
          .map((s) => ({
            Id: s.id,
            Type: 'xmltv',
            Path: s.url,
            EnableAllTuners: true,
          })),
      });
    }
    return c.json({});
  });
  app.get('/system/info/storage', requireJellyfinAuth, async (c) => {
    const db = c.get('db');
    const allLibs = await db.select().from(libraries).orderBy(asc(libraries.name));
    const folder = (path: string, storageType: string, used = 0, free = 5 * 1024 * 1024 * 1024) => ({
      Path: path,
      FreeSpace: free,
      UsedSpace: used,
      StorageType: storageType,
      DeviceId: 'airfin-edge',
    });
    return c.json({
      ProgramDataFolder: folder('cloudflare://d1/airfin-db', 'Cloudflare D1', 1024 * 1024, 5 * 1024 * 1024 * 1024),
      WebFolder: folder('cloudflare://assets/web', 'Workers Assets', 60 * 1024 * 1024, 1024 * 1024 * 1024),
      ImageCacheFolder: folder('https://image.tmdb.org (302 CDN)', 'TMDB CDN', 0, 100 * 1024 * 1024 * 1024),
      CacheFolder: folder('cloudflare://kv/airfin-kv', 'Cloudflare KV', 1024 * 64, 1024 * 1024 * 1024),
      LogFolder: folder('cloudflare://workers/logs', 'Workers Logs', 0, 1024 * 1024 * 1024),
      InternalMetadataFolder: folder('cloudflare://d1/media_items', 'Cloudflare D1', 1024 * 512, 5 * 1024 * 1024 * 1024),
      TranscodingTempFolder: folder('disabled (DirectPlay Only)', 'None', 0, 1024 * 1024 * 1024),
      Libraries: allLibs.map((lib) => ({
        Id: lib.id,
        Name: lib.name,
        Folders: [folder(`${lib.storageId}://${lib.rootFolderId}`, 'Cloud Storage')],
      })),
    });
  });
  app.get('/mediasegments/:itemId', requireJellyfinAuth, async (c) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    const db = c.get('db');
    const [item] = await db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).limit(1);
    if (!item) return c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
    const segments = await c.get('plugins').getPluginMediaSegments(db, c.get('tmdb'), item);
    return c.json({
      Items: segments,
      TotalRecordCount: segments.length,
      StartIndex: 0,
    });
  });
  app.get('/localization/options', (c) =>
    c.json([
      { Name: 'Chinese Simplified', Value: 'zh-cn' },
      { Name: 'English (United States)', Value: 'en-us' },
    ]),
  );
  app.get('/localization/cultures', (c) =>
    c.json([
      { Name: 'Chinese', DisplayName: '中文', TwoLetterISOLanguageName: 'zh', ThreeLetterISOLanguageName: 'zho', ThreeLetterISOLanguageNames: ['zho', 'chi'] },
      { Name: 'English', DisplayName: 'English', TwoLetterISOLanguageName: 'en', ThreeLetterISOLanguageName: 'eng', ThreeLetterISOLanguageNames: ['eng'] },
      { Name: 'Japanese', DisplayName: '日本語', TwoLetterISOLanguageName: 'ja', ThreeLetterISOLanguageName: 'jpn', ThreeLetterISOLanguageNames: ['jpn'] },
    ]),
  );
  app.get('/localization/countries', (c) =>
    c.json([
      { Name: 'China', DisplayName: 'China', TwoLetterISORegionName: 'CN', ThreeLetterISORegionName: 'CHN' },
      { Name: 'United States', DisplayName: 'United States', TwoLetterISORegionName: 'US', ThreeLetterISORegionName: 'USA' },
      { Name: 'Hong Kong', DisplayName: 'Hong Kong', TwoLetterISORegionName: 'HK', ThreeLetterISORegionName: 'HKG' },
      { Name: 'Taiwan', DisplayName: 'Taiwan', TwoLetterISORegionName: 'TW', ThreeLetterISORegionName: 'TWN' },
      { Name: 'Japan', DisplayName: 'Japan', TwoLetterISORegionName: 'JP', ThreeLetterISORegionName: 'JPN' },
    ]),
  );
  app.get('/localization/parentalratings', (c) => c.json([]));
  app.get('/repositories', requireJellyfinAuth, (c) => c.json([]));
  app.get('/branding/css', (c) => c.text('', 200, { 'Content-Type': 'text/css; charset=utf-8' }));
  app.get('/system/endpoint', (c) => c.json({ IsLocal: true, IsInNetwork: true }));

  const emptyPaged = (c: Context<JellyfinEnv>) =>
    c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });
  app.get('/artists', requireJellyfinAuth, emptyPaged);
  app.get('/studios', requireJellyfinAuth, emptyPaged);
  app.get('/items/:itemId/metadataeditor', requireJellyfinAuth, (c) =>
    c.json({
      ParentalRatingOptions: [],
      Countries: [],
      Cultures: [],
      ExternalIdInfos: [
        {
          Name: 'TheMovieDb',
          Key: 'Tmdb',
          UrlFormatString: 'https://www.themoviedb.org/movie/{0}',
        },
        {
          Name: 'IMDb',
          Key: 'Imdb',
          UrlFormatString: 'https://www.imdb.com/title/{0}',
        },
      ],
      ContentTypeOptions: [],
    }),
  );

  app.get('/playback/bitratetest', requireJellyfinAuth, (c) => {
    const requested = Number(c.req.query('Size') || c.req.query('size') || 100_000);
    const size = Math.min(2_000_000, Math.max(1024, Number.isFinite(requested) ? requested : 100_000));
    return new Response(new Uint8Array(size), {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(size),
        'Cache-Control': 'no-store',
      },
    });
  });

  // WebSocket keepalive endpoint so jellyfin-web does not spam 404 reconnect errors
  app.get('/socket', (c) => {
    const upgrade = c.req.header('Upgrade');
    if (upgrade?.toLowerCase() !== 'websocket') {
      return c.text('Expected WebSocket upgrade', 426);
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();
    server.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { MessageType?: string };
        if (msg.MessageType === 'KeepAlive') {
          server.send(JSON.stringify({ MessageType: 'KeepAlive' }));
        }
      } catch {
        // ignore non-json frames
      }
    });
    return new Response(null, { status: 101, webSocket: client });
  });

  return app;
}
