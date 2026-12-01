import { eq } from 'drizzle-orm';
import { mediaItems } from '../schema';
import type { AirfinPlugin, PlaybackPluginEvent, PluginContext } from './types';

export interface TraktScrobbleConfig extends Record<string, unknown> {
  clientId: string;
  accessToken: string;
  scrobbleMinProgress: number;
}

const DEFAULT_CONFIG: TraktScrobbleConfig = {
  clientId: '',
  accessToken: '',
  scrobbleMinProgress: 80,
};

function normalizeConfig(raw: unknown): TraktScrobbleConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const minProg = Number(obj['scrobbleMinProgress']);
  return {
    clientId: typeof obj['clientId'] === 'string' ? obj['clientId'].trim() : '',
    accessToken: typeof obj['accessToken'] === 'string' ? obj['accessToken'].trim() : '',
    scrobbleMinProgress:
      Number.isFinite(minProg) && minProg >= 50 && minProg <= 99
        ? Math.floor(minProg)
        : DEFAULT_CONFIG.scrobbleMinProgress,
  };
}

async function buildTraktMediaPayload(
  ctx: PluginContext<TraktScrobbleConfig>,
  event: PlaybackPluginEvent,
): Promise<Record<string, unknown> | null> {
  const { item, db } = event.item ? { item: event.item, db: ctx.db } : { item: null, db: ctx.db };
  if (!item) return null;

  if (item.type === 'Movie' && (item.tmdbId || item.imdbId)) {
    return {
      movie: {
        ids: {
          ...(item.tmdbId ? { tmdb: item.tmdbId } : {}),
          ...(item.imdbId ? { imdb: item.imdbId } : {}),
        },
      },
    };
  }

  if (item.type === 'Episode' && item.seriesId && item.seasonNumber != null && item.episodeNumber != null) {
    const [series] = await db
      .select()
      .from(mediaItems)
      .where(eq(mediaItems.id, item.seriesId))
      .limit(1);
    if (series?.tmdbId || series?.imdbId) {
      return {
        show: {
          ids: {
            ...(series.tmdbId ? { tmdb: series.tmdbId } : {}),
            ...(series.imdbId ? { imdb: series.imdbId } : {}),
          },
        },
        episode: {
          season: item.seasonNumber,
          number: item.episodeNumber,
        },
      };
    }
  }

  return null;
}

async function postTrakt(
  ctx: PluginContext<TraktScrobbleConfig>,
  path: string,
  body: Record<string, unknown>,
): Promise<void> {
  if (!ctx.config.clientId || !ctx.config.accessToken) return;
  await ctx.fetchFn(`https://api.trakt.tv${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ctx.config.accessToken}`,
      'trakt-api-version': '2',
      'trakt-api-key': ctx.config.clientId,
    },
    body: JSON.stringify(body),
  });
}

function calcProgress(event: PlaybackPluginEvent): number {
  if (!event.runtimeTicks || event.runtimeTicks <= 0) return 0;
  return Math.min(100, Math.max(0, Number(((event.positionTicks / event.runtimeTicks) * 100).toFixed(1))));
}

export const traktScrobblePlugin: AirfinPlugin<TraktScrobbleConfig> = {
  id: 'trakt-scrobble',
  name: 'Trakt Scrobble',
  version: '1.0.0',
  category: 'General',
  description: 'Automatically scrobbles playback start, stop, and played status to Trakt.tv.',
  defaultInstalled: false,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'clientId',
      label: 'Trakt Client ID',
      type: 'text',
    },
    {
      key: 'accessToken',
      label: 'Trakt OAuth Access Token',
      type: 'password',
    },
    {
      key: 'scrobbleMinProgress',
      label: 'Minimum completion % to scrobble as watched',
      type: 'number',
      min: 50,
      max: 99,
    },
  ],
  normalizeConfig,
  hooks: {
    async onPlaybackStarted(ctx, event) {
      const media = await buildTraktMediaPayload(ctx, event);
      if (!media) return;
      await postTrakt(ctx, '/scrobble/start', { ...media, progress: calcProgress(event) });
    },
    async onPlaybackStopped(ctx, event) {
      const media = await buildTraktMediaPayload(ctx, event);
      if (!media) return;
      const progress = calcProgress(event);
      const endpoint =
        event.completed || progress >= ctx.config.scrobbleMinProgress
          ? '/scrobble/stop'
          : '/scrobble/pause';
      await postTrakt(ctx, endpoint, { ...media, progress });
    },
    async onItemPlayed(ctx, event) {
      const media = await buildTraktMediaPayload(ctx, event);
      if (!media) return;
      if (media['movie']) {
        await postTrakt(ctx, '/sync/history', { movies: [media['movie']] });
      }
    },
  },
};
