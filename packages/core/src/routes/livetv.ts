import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { requireJellyfinAuth } from '../auth';
import { resolveTargetUserId, toJellyfinUserId } from '../user-ids';
import type { JellyfinEnv } from '../context';
import type { JellyfinDatabase } from '../db';
import { generateId } from '../ids';
import { syncAllLiveTv, syncLiveTvSource } from '../livetv/service';
import {
  liveTvChannels,
  liveTvPrograms,
  liveTvSources,
  type LiveTvChannelRow,
  type LiveTvProgramRow,
} from '../livetv/schema';
import { decodeGenreId, loadExtraFavorites } from './extras';

export const VIRTUAL_LIVETV_VIEW_ID = 'virtual-livetv';

export function parseChannelGroups(groupName?: string | null): string[] {
  if (!groupName) return [];
  return Array.from(
    new Set(
      groupName
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

function normalizeTvgKeys(tvgId?: string | null, name?: string | null): string[] {
  const keys: string[] = [];
  if (tvgId) {
    const full = tvgId.trim().toLowerCase();
    if (full) keys.push(full);
    const base = full.split('@')[0]?.trim();
    if (base && base !== full) keys.push(base);
  }
  if (name) {
    const n = name.trim().toLowerCase();
    if (n && !keys.includes(n)) keys.push(n);
  }
  return keys;
}

function classifyProgramCategory(category?: string | null) {
  const cat = (category || '').toLowerCase();
  const isMovie = /\b(movie|film|cinema)\b|电影/.test(cat);
  const isSports = /\b(sport|football|soccer|basketball|baseball|hockey|tennis|golf|racing)\b|体育/.test(cat);
  const isKids = /\b(kid|child|cartoon|animation|family)\b|少儿|动画/.test(cat);
  const isNews = /\b(news|weather|business|politics)\b|新闻|资讯/.test(cat);
  const isSeries = !isMovie && !isSports && !isKids && !isNews;
  return { isMovie, isSports, isKids, isNews, isSeries };
}

export function formatLiveTvProgramDto(
  prog: LiveTvProgramRow,
  channelId: string,
  channelName: string,
  serverId: string,
) {
  const flags = classifyProgramCategory(prog.category);
  return {
    Name: prog.title,
    ServerId: serverId,
    Id: prog.id,
    ChannelId: channelId,
    ChannelName: channelName,
    Type: 'Program',
    IsLive: true,
    IsMovie: flags.isMovie,
    IsSports: flags.isSports,
    IsKids: flags.isKids,
    IsNews: flags.isNews,
    IsSeries: flags.isSeries,
    MediaType: 'Video',
    Overview: prog.overview ?? undefined,
    StartDate: new Date(prog.startAt).toISOString(),
    EndDate: new Date(prog.endAt).toISOString(),
    Genres: prog.category ? [prog.category] : [],
    ImageTags: prog.iconUrl ? { Primary: 'epg' } : {},
    BackdropImageTags: [],
  };
}

export function formatLiveTvChannelDto(options: {
  channel: LiveTvChannelRow;
  serverId: string;
  isFavorite?: boolean;
  currentProgram?: LiveTvProgramRow | null;
}) {
  const { channel, serverId, isFavorite = false, currentProgram } = options;
  const groups = parseChannelGroups(channel.groupName);
  return {
    Name: channel.name,
    ServerId: serverId,
    Id: channel.id,
    Number: channel.number ?? undefined,
    ChannelNumber: channel.number ?? undefined,
    Type: 'TvChannel',
    ChannelType: 'TV',
    MediaType: 'Video',
    IsFolder: false,
    IsLive: true,
    Genres: groups,
    Tags: groups,
    ImageTags: channel.logoUrl ? { Primary: 'logo' } : {},
    BackdropImageTags: [],
    CurrentProgram: currentProgram
      ? formatLiveTvProgramDto(currentProgram, channel.id, channel.name, serverId)
      : undefined,
    UserData: {
      PlaybackPositionTicks: 0,
      PlayCount: 0,
      IsFavorite: isFavorite,
      Played: false,
      Key: channel.id,
    },
  };
}

export function formatLiveTvPlaybackInfo(
  channel: LiveTvChannelRow,
  token?: string,
) {
  const isHls = /\.m3u8(\?|$)/i.test(channel.streamUrl);
  const container = isHls ? 'hls' : 'ts';
  const apiKeyQuery = token ? `?api_key=${encodeURIComponent(token)}` : '';
  const liveUrl = `/Videos/${channel.id}/live.m3u8${apiKeyQuery}`;
  return {
    MediaSources: [
      {
        Protocol: 'Http',
        Id: channel.id,
        Path: channel.streamUrl,
        Type: 'Default',
        Container: container,
        Name: channel.name,
        IsRemote: true,
        IsInfiniteStream: true,
        SupportsDirectPlay: !isHls,
        SupportsDirectStream: !isHls,
        SupportsTranscoding: isHls,
        DirectStreamUrl: !isHls ? liveUrl : undefined,
        TranscodingUrl: isHls ? liveUrl : undefined,
        TranscodingSubProtocol: isHls ? 'hls' : undefined,
        TranscodingContainer: isHls ? 'ts' : undefined,
        MediaStreams: [
          { Type: 'Video', Index: 0, Codec: 'h264', IsDefault: true },
          { Type: 'Audio', Index: 1, Codec: 'aac', IsDefault: true },
        ],
      },
    ],
    PlaySessionId: `livetv-${channel.id}`,
  };
}

export async function findCurrentProgramsMap(
  db: JellyfinDatabase,
  channels: LiveTvChannelRow[],
): Promise<Map<string, LiveTvProgramRow>> {
  const map = new Map<string, LiveTvProgramRow>();
  if (channels.length === 0) return map;

  const now = Date.now();
  const allPrograms = await db.select().from(liveTvPrograms).where(isNull(liveTvPrograms.deletedAt));

  const byTvgLower = new Map<string, LiveTvProgramRow>();
  for (const p of allPrograms) {
    if (p.startAt <= now && p.endAt >= now) {
      byTvgLower.set(p.channelTvgId.toLowerCase(), p);
    }
  }

  for (const ch of channels) {
    for (const key of normalizeTvgKeys(ch.tvgId, ch.name)) {
      const match = byTvgLower.get(key);
      if (match) {
        map.set(ch.id, match);
        break;
      }
    }
  }
  return map;
}

async function softDeleteSource(db: JellyfinDatabase, sourceId: string): Promise<void> {
  const deletedAt = Date.now();
  const tombstone = { deletedAt, updatedAt: deletedAt };
  await db.update(liveTvSources).set(tombstone).where(eq(liveTvSources.id, sourceId));
  await db.update(liveTvChannels).set(tombstone).where(eq(liveTvChannels.sourceId, sourceId));
  await db.update(liveTvPrograms).set(tombstone).where(eq(liveTvPrograms.sourceId, sourceId));
}

export function registerLiveTvRoutes(app: Hono<JellyfinEnv>): void {
  const requireAdmin = (c: Context<JellyfinEnv>) => {
    const user = c.get('currentUser');
    return Boolean(user?.isAdmin);
  };

  const resolveReqUserId = (c: Context<JellyfinEnv>): Promise<string | null> => {
    const currentUser = c.get('currentUser')!;
    const reqId =
      c.req.param('userId') || c.req.query('userId') || c.req.query('UserId') || currentUser.id;
    return resolveTargetUserId(c.get('auth'), currentUser, reqId);
  };

  const emptyPaged = (c: Context<JellyfinEnv>) =>
    c.json({ Items: [], TotalRecordCount: 0, StartIndex: 0 });

  // =========================================================
  // 1. Dashboard: Tuner Hosts (M3U) & Listing Providers (XMLTV)
  // =========================================================

  app.get('/livetv/tunerhosts/types', requireJellyfinAuth, (c) =>
    c.json([{ Id: 'm3u', Name: 'M3U Tuner' }]),
  );

  app.post('/livetv/tunerhosts', requireJellyfinAuth, async (c) => {
    if (!requireAdmin(c)) return c.json({ error: 'Forbidden' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      Id?: string;
      Type?: string;
      Url?: string;
      FriendlyName?: string;
      UserAgent?: string;
    };
    const url = (body.Url || '').trim();
    if (!url) return c.json({ error: 'M3U Url is required' }, 400);

    const db = c.get('db');
    const now = Date.now();
    const id = body.Id?.trim() || generateId();
    const name = body.FriendlyName?.trim() || 'M3U Tuner';

    const [existing] = await db
      .select()
      .from(liveTvSources)
      .where(eq(liveTvSources.id, id))
      .limit(1);

    const row = {
      id,
      kind: 'm3u' as const,
      name,
      url,
      userAgent: body.UserAgent?.trim() || null,
      isEnabled: true,
      deletedAt: null,
      lastSyncedAt: existing?.lastSyncedAt ?? null,
      lastError: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existing) {
      await db.update(liveTvSources).set(row).where(eq(liveTvSources.id, id));
    } else {
      await db.insert(liveTvSources).values(row);
    }

    await syncLiveTvSource(db, row, c.get('fetchFn'));

    return c.json({
      Id: row.id,
      Url: row.url,
      Type: 'm3u',
      FriendlyName: row.name,
      UserAgent: row.userAgent ?? undefined,
      AllowHWTranscoding: false,
      TunerCount: 0,
    });
  });

  app.delete('/livetv/tunerhosts', requireJellyfinAuth, async (c) => {
    if (!requireAdmin(c)) return c.json({ error: 'Forbidden' }, 403);
    const id = c.req.query('id') || c.req.query('Id');
    if (!id) return c.json({ error: 'Tuner id is required' }, 400);
    await softDeleteSource(c.get('db'), id);
    return c.body(null, 204);
  });

  app.get('/livetv/listingproviders/default', requireJellyfinAuth, (c) =>
    c.json({
      Type: 'xmltv',
      Path: '',
      EnableAllTuners: true,
    }),
  );

  app.post('/livetv/listingproviders', requireJellyfinAuth, async (c) => {
    if (!requireAdmin(c)) return c.json({ error: 'Forbidden' }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      Id?: string;
      Type?: string;
      Path?: string;
      Url?: string;
      UserAgent?: string;
    };
    const url = (body.Path || body.Url || '').trim();
    if (!url) return c.json({ error: 'XMLTV Path/Url is required' }, 400);

    const db = c.get('db');
    const now = Date.now();
    const id = body.Id?.trim() || generateId();

    const [existing] = await db
      .select()
      .from(liveTvSources)
      .where(eq(liveTvSources.id, id))
      .limit(1);

    const row = {
      id,
      kind: 'xmltv' as const,
      name: 'XMLTV',
      url,
      userAgent: body.UserAgent?.trim() || null,
      isEnabled: true,
      deletedAt: null,
      lastSyncedAt: existing?.lastSyncedAt ?? null,
      lastError: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existing) {
      await db.update(liveTvSources).set(row).where(eq(liveTvSources.id, id));
    } else {
      await db.insert(liveTvSources).values(row);
    }

    await syncLiveTvSource(db, row, c.get('fetchFn'));

    return c.json({
      Id: row.id,
      Type: 'xmltv',
      Path: row.url,
      EnableAllTuners: true,
    });
  });

  app.delete('/livetv/listingproviders', requireJellyfinAuth, async (c) => {
    if (!requireAdmin(c)) return c.json({ error: 'Forbidden' }, 403);
    const id = c.req.query('id') || c.req.query('Id');
    if (!id) return c.json({ error: 'Listing provider id is required' }, 400);
    await softDeleteSource(c.get('db'), id);
    return c.body(null, 204);
  });

  // =========================================================
  // 2. Live TV Info, GuideInfo, Channels & Programs
  // =========================================================

  app.get('/livetv/info', requireJellyfinAuth, async (c) => {
    const db = c.get('db');
    const [allUsers, chs] = await Promise.all([
      c.get('auth').listUsers(),
      db.select({ id: liveTvChannels.id }).from(liveTvChannels).where(isNull(liveTvChannels.deletedAt)).limit(1),
    ]);
    return c.json({
      Services: [],
      IsEnabled: chs.length > 0,
      EnabledUsers: await Promise.all(allUsers.map((u) => toJellyfinUserId(u.id))),
    });
  });

  app.get('/livetv/guideinfo', requireJellyfinAuth, async (c) => {
    const db = c.get('db');
    const progs = await db
      .select({ startAt: liveTvPrograms.startAt, endAt: liveTvPrograms.endAt })
      .from(liveTvPrograms)
      .where(isNull(liveTvPrograms.deletedAt));

    const now = Date.now();
    if (progs.length === 0) {
      return c.json({
        StartDate: new Date(now - 3_600_000).toISOString(),
        EndDate: new Date(now + 24 * 3_600_000).toISOString(),
      });
    }

    let minStart = progs[0]!.startAt;
    let maxEnd = progs[0]!.endAt;
    for (const p of progs) {
      if (p.startAt < minStart) minStart = p.startAt;
      if (p.endAt > maxEnd) maxEnd = p.endAt;
    }
    return c.json({
      StartDate: new Date(minStart).toISOString(),
      EndDate: new Date(maxEnd).toISOString(),
    });
  });

  app.get('/livetv/channels', requireJellyfinAuth, async (c) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const db = c.get('db');

    const startIndex = Math.max(0, Number(c.req.query('StartIndex') || c.req.query('startIndex') || 0));
    const limit = Math.min(500, Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || 100)));
    const searchTerm = (c.req.query('SearchTerm') || c.req.query('searchTerm') || '').trim().toLowerCase();
    const filters = (c.req.query('Filters') || c.req.query('filters') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const isFavFilter =
      (c.req.query('IsFavorite') || c.req.query('isFavorite') || '').toLowerCase() === 'true' ||
      filters.includes('isfavorite');

    const groupFilterSet = new Set<string>();
    for (const raw of [
      c.req.query('Genres') || c.req.query('genres') || '',
      c.req.query('Tags') || c.req.query('tags') || '',
    ]) {
      for (const part of raw.split(/[|,]/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        groupFilterSet.add(part);
      }
    }
    const genreIdsRaw = c.req.query('GenreIds') || c.req.query('genreIds') || '';
    for (const gid of genreIdsRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      const decoded = decodeGenreId(gid);
      if (decoded) groupFilterSet.add(decoded.toLowerCase());
    }

    let channels = await db
      .select()
      .from(liveTvChannels)
      .where(isNull(liveTvChannels.deletedAt))
      .orderBy(asc(liveTvChannels.sortOrder), asc(liveTvChannels.name));

    const extraFavs = await loadExtraFavorites(db, targetId);
    if (isFavFilter) {
      channels = channels.filter((ch) => extraFavs.has(ch.id));
    }
    if (groupFilterSet.size > 0) {
      channels = channels.filter((ch) =>
        parseChannelGroups(ch.groupName).some((g) => groupFilterSet.has(g.toLowerCase())),
      );
    }
    if (searchTerm) {
      channels = channels.filter(
        (ch) =>
          ch.name.toLowerCase().includes(searchTerm) ||
          (ch.groupName ? ch.groupName.toLowerCase().includes(searchTerm) : false),
      );
    }

    const paged = channels.slice(startIndex, startIndex + limit);
    const curProgMap = await findCurrentProgramsMap(db, paged);
    const serverId = c.get('server').id;

    return c.json({
      Items: paged.map((channel) =>
        formatLiveTvChannelDto({
          channel,
          serverId,
          isFavorite: extraFavs.has(channel.id),
          currentProgram: curProgMap.get(channel.id),
        }),
      ),
      TotalRecordCount: channels.length,
      StartIndex: startIndex,
    });
  });

  app.get('/livetv/channels/:channelId', requireJellyfinAuth, async (c) => {
    const targetId = await resolveReqUserId(c);
    if (!targetId) return c.json({ error: 'Forbidden' }, 403);
    const channelId = c.req.param('channelId');
    const db = c.get('db');
    const [channel] = await db
      .select()
      .from(liveTvChannels)
      .where(and(eq(liveTvChannels.id, channelId), isNull(liveTvChannels.deletedAt)))
      .limit(1);
    if (!channel) return c.json({ error: 'Channel not found' }, 404);

    const [extraFavs, curProgMap] = await Promise.all([
      loadExtraFavorites(db, targetId),
      findCurrentProgramsMap(db, [channel]),
    ]);
    return c.json(
      formatLiveTvChannelDto({
        channel,
        serverId: c.get('server').id,
        isFavorite: extraFavs.has(channel.id),
        currentProgram: curProgMap.get(channel.id),
      }),
    );
  });

  const handleGetPrograms = async (c: Context<JellyfinEnv>) => {
    const db = c.get('db');
    const body =
      c.req.method === 'POST'
        ? ((await c.req.json().catch(() => ({}))) as {
            ChannelIds?: string[];
            MinEndDate?: string;
            MaxStartDate?: string;
            IsAiring?: boolean;
            StartIndex?: number;
            Limit?: number;
          })
        : {};

    const channelIdsParam = [
      ...(c.req.query('ChannelIds') || c.req.query('channelIds') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      ...(Array.isArray(body.ChannelIds) ? body.ChannelIds : []),
    ];
    const minEndRaw = c.req.query('MinEndDate') || c.req.query('minEndDate') || body.MinEndDate;
    const maxStartRaw =
      c.req.query('MaxStartDate') || c.req.query('maxStartDate') || body.MaxStartDate;
    const minEndAt = minEndRaw ? Date.parse(minEndRaw) : null;
    const maxStartAt = maxStartRaw ? Date.parse(maxStartRaw) : null;
    const isAiring =
      (c.req.query('IsAiring') || c.req.query('isAiring') || '').toLowerCase() === 'true' ||
      body.IsAiring === true;
    const hasAiredRaw = (c.req.query('HasAired') || c.req.query('hasAired') || '').toLowerCase();
    const parseOptBool = (key: string): boolean | null => {
      const v = (c.req.query(key) || c.req.query(key[0]!.toLowerCase() + key.slice(1)) || '').toLowerCase();
      if (v === 'true') return true;
      if (v === 'false') return false;
      return null;
    };
    const isMovieFilter = parseOptBool('IsMovie');
    const isSportsFilter = parseOptBool('IsSports');
    const isKidsFilter = parseOptBool('IsKids');
    const isNewsFilter = parseOptBool('IsNews');
    const isSeriesFilter = parseOptBool('IsSeries');

    const startIndex = Math.max(
      0,
      Number(c.req.query('StartIndex') || c.req.query('startIndex') || body.StartIndex || 0),
    );
    const limit = Math.min(
      500,
      Math.max(1, Number(c.req.query('Limit') || c.req.query('limit') || body.Limit || 200)),
    );

    const [channels, allPrograms] = await Promise.all([
      db.select().from(liveTvChannels).where(isNull(liveTvChannels.deletedAt)),
      db
        .select()
        .from(liveTvPrograms)
        .where(isNull(liveTvPrograms.deletedAt))
        .orderBy(asc(liveTvPrograms.startAt)),
    ]);

    const channelFilterSet = channelIdsParam.length > 0 ? new Set(channelIdsParam) : null;
    const tvgToChannel = new Map<string, LiveTvChannelRow>();
    for (const ch of channels) {
      if (channelFilterSet && !channelFilterSet.has(ch.id)) continue;
      for (const key of normalizeTvgKeys(ch.tvgId, ch.name)) {
        if (!tvgToChannel.has(key)) tvgToChannel.set(key, ch);
      }
    }

    const now = Date.now();
    const matched: Array<{ prog: LiveTvProgramRow; ch: LiveTvChannelRow }> = [];
    for (const prog of allPrograms) {
      const ch = tvgToChannel.get(prog.channelTvgId.toLowerCase());
      if (!ch) continue;
      if (minEndAt !== null && prog.endAt < minEndAt) continue;
      if (maxStartAt !== null && prog.startAt > maxStartAt) continue;
      if (isAiring && !(prog.startAt <= now && prog.endAt >= now)) continue;
      if (hasAiredRaw === 'false' && prog.endAt < now) continue;
      if (hasAiredRaw === 'true' && prog.endAt >= now) continue;

      const flags = classifyProgramCategory(prog.category);
      if (isMovieFilter !== null && flags.isMovie !== isMovieFilter) continue;
      if (isSportsFilter !== null && flags.isSports !== isSportsFilter) continue;
      if (isKidsFilter !== null && flags.isKids !== isKidsFilter) continue;
      if (isNewsFilter !== null && flags.isNews !== isNewsFilter) continue;
      if (isSeriesFilter !== null && flags.isSeries !== isSeriesFilter) continue;

      matched.push({ prog, ch });
    }

    const paged = matched.slice(startIndex, startIndex + limit);
    const serverId = c.get('server').id;
    return c.json({
      Items: paged.map(({ prog, ch }) => formatLiveTvProgramDto(prog, ch.id, ch.name, serverId)),
      TotalRecordCount: matched.length,
      StartIndex: startIndex,
    });
  };

  app.get('/livetv/programs', requireJellyfinAuth, handleGetPrograms);
  app.post('/livetv/programs', requireJellyfinAuth, handleGetPrograms);
  app.get('/livetv/programs/recommended', requireJellyfinAuth, handleGetPrograms);

  app.get('/livetv/programs/:programId', requireJellyfinAuth, async (c) => {
    const programId = c.req.param('programId');
    const db = c.get('db');
    const [prog] = await db
      .select()
      .from(liveTvPrograms)
      .where(and(eq(liveTvPrograms.id, programId), isNull(liveTvPrograms.deletedAt)))
      .limit(1);
    if (!prog) return c.json({ error: 'Program not found' }, 404);
    const channels = await db.select().from(liveTvChannels).where(isNull(liveTvChannels.deletedAt));
    const ch = channels.find(
      (x) =>
        (x.tvgId && x.tvgId.toLowerCase() === prog.channelTvgId.toLowerCase()) ||
        x.name.toLowerCase() === prog.channelTvgId.toLowerCase(),
    );
    return c.json(
      formatLiveTvProgramDto(
        prog,
        ch?.id ?? prog.channelTvgId,
        ch?.name ?? prog.channelTvgId,
        c.get('server').id,
      ),
    );
  });

  // DVR / Recordings / Timers stubs (Workers has no local disk recording)
  app.get('/livetv/recordings', requireJellyfinAuth, emptyPaged);
  app.get('/livetv/recordings/folders', requireJellyfinAuth, emptyPaged);
  app.get('/livetv/timers', requireJellyfinAuth, emptyPaged);
  app.get('/livetv/seriestimers', requireJellyfinAuth, emptyPaged);

  // Direct 302 redirect for HLS live stream URLs
  const handleLiveStreamRedirect = async (c: Context<JellyfinEnv>) => {
    const itemId = c.req.param('itemId');
    if (!itemId) return c.json({ error: 'Channel not found' }, 404);
    const [channel] = await c
      .get('db')
      .select()
      .from(liveTvChannels)
      .where(and(eq(liveTvChannels.id, itemId), isNull(liveTvChannels.deletedAt)))
      .limit(1);
    if (!channel) return c.json({ error: 'Channel not found' }, 404);
    return new Response(null, {
      status: 302,
      headers: {
        Location: channel.streamUrl,
        'Cache-Control': 'no-store',
      },
    });
  };

  app.get('/videos/:itemId/live.m3u8', handleLiveStreamRedirect);
  app.get('/videos/:itemId/master.m3u8', handleLiveStreamRedirect);

  // Trigger Live TV refresh via Scheduled Task or Admin
  app.post('/livetv/refresh', requireJellyfinAuth, async (c) => {
    if (!requireAdmin(c)) return c.json({ error: 'Forbidden' }, 403);
    const results = await syncAllLiveTv(c.get('db'), c.get('fetchFn'));
    return c.json({ ok: true, results });
  });
}
