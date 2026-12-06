import { EXTERNAL_ID_PROVIDERS, loadExternalIds, type ExternalId } from '../items';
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

function traktIds(externalIds: ExternalId[], tmdbProvider: string): Record<string, number | string> {
  const tmdb = externalIds.find((id) => id.provider === tmdbProvider)?.externalId;
  const imdb = externalIds.find((id) => id.provider === EXTERNAL_ID_PROVIDERS.imdb)?.externalId;
  return {
    ...(tmdb ? { tmdb: Number(tmdb) } : {}),
    ...(imdb ? { imdb } : {}),
  };
}

async function buildTraktMediaPayload(
  ctx: PluginContext<TraktScrobbleConfig>,
  event: PlaybackPluginEvent,
): Promise<Record<string, unknown> | null> {
  const item = event.item;
  if (!item) return null;

  if (item.type === 'Movie') {
    const ids = traktIds((await loadExternalIds(ctx.db, [item.id])).get(item.id) ?? [], EXTERNAL_ID_PROVIDERS.tmdbMovie);
    return Object.keys(ids).length > 0 ? { movie: { ids } } : null;
  }

  if (item.type === 'Episode' && item.rootId && item.parentIndexNumber != null && item.indexNumber != null) {
    const ids = traktIds((await loadExternalIds(ctx.db, [item.rootId])).get(item.rootId) ?? [], EXTERNAL_ID_PROVIDERS.tmdbTv);
    if (Object.keys(ids).length > 0) {
      return {
        show: { ids },
        episode: { season: item.parentIndexNumber, number: item.indexNumber },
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
