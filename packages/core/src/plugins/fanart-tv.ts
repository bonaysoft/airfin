import { EXTERNAL_ID_PROVIDERS, getExternalId } from '../items';
import type { MediaItemRow } from '../schema';
import type { AirfinPlugin, PluginContext } from './types';

export interface FanartTvConfig extends Record<string, unknown> {
  apiKey: string;
  language: string;
}

const DEFAULT_CONFIG: FanartTvConfig = {
  apiKey: '',
  language: 'zh',
};

const FANART_CACHE_TTL = 86_400; // 24h

interface FanartAsset {
  url: string;
  lang?: string;
  likes?: string;
}

interface FanartMovieResponse {
  hdmovielogo?: FanartAsset[];
  movielogo?: FanartAsset[];
  moviethumb?: FanartAsset[];
  hdmovieclearart?: FanartAsset[];
  moviebanner?: FanartAsset[];
}

function normalizeConfig(raw: unknown): FanartTvConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    apiKey: typeof obj['apiKey'] === 'string' ? obj['apiKey'].trim() : '',
    language:
      typeof obj['language'] === 'string' && obj['language'].trim()
        ? obj['language'].trim().toLowerCase()
        : DEFAULT_CONFIG.language,
  };
}

function pickBestAsset(assets: FanartAsset[] | undefined, preferredLang: string): string | null {
  if (!assets || assets.length === 0) return null;
  const sorted = [...assets].sort((a, b) => Number(b.likes ?? 0) - Number(a.likes ?? 0));
  const exact = sorted.find((a) => (a.lang || '').toLowerCase() === preferredLang);
  if (exact?.url) return exact.url;
  const english = sorted.find((a) => (a.lang || '').toLowerCase() === 'en');
  if (english?.url) return english.url;
  const neutral = sorted.find((a) => !a.lang || a.lang === '00');
  if (neutral?.url) return neutral.url;
  return sorted[0]?.url ?? null;
}

async function fetchMovieFanart(
  ctx: PluginContext<FanartTvConfig>,
  id: string,
): Promise<FanartMovieResponse | null> {
  if (!ctx.config.apiKey) return null;
  const cacheKey = `fanart:v1:movie:${id}`;
  const cached = await ctx.cache.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached) as FanartMovieResponse;
    } catch {
      // ignore bad cache
    }
  }

  const url = `https://webservice.fanart.tv/v3/movies/${encodeURIComponent(id)}?api_key=${encodeURIComponent(ctx.config.apiKey)}`;
  const res = await ctx.fetchFn(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) return null;

  const data = (await res.json()) as FanartMovieResponse;
  await ctx.cache.put(cacheKey, JSON.stringify(data), { ttlSeconds: FANART_CACHE_TTL });
  return data;
}

export const fanartTvPlugin: AirfinPlugin<FanartTvConfig> = {
  id: 'fanart-tv',
  name: 'Fanart.tv Artwork',
  version: '1.0.0',
  category: 'Metadata',
  description:
    'Provides transparent Logo, ClearArt, Banner, and Thumb 302 redirects from Fanart.tv (cached in KV).',
  defaultInstalled: false,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'apiKey',
      label: 'Fanart.tv API Key',
      type: 'password',
      description: 'Personal or project API key from fanart.tv/get-an-api-key',
    },
    {
      key: 'language',
      label: 'Preferred artwork language',
      type: 'text',
      placeholder: 'zh',
      description: '2-letter ISO code (e.g. zh, en). Falls back to English automatically.',
    },
  ],
  normalizeConfig,
  hooks: {
    async resolveImageUrl(ctx, item: MediaItemRow, imageType: string): Promise<string | null> {
      if (!ctx.config.apiKey || item.type !== 'Movie') return null;
      const lookupId =
        (await getExternalId(ctx.db, item.id, EXTERNAL_ID_PROVIDERS.tmdbMovie)) ??
        (await getExternalId(ctx.db, item.id, EXTERNAL_ID_PROVIDERS.imdb));
      if (!lookupId) return null;

      const lowerType = imageType.toLowerCase();
      if (!['logo', 'clearart', 'banner', 'thumb'].includes(lowerType)) return null;

      const data = await fetchMovieFanart(ctx, lookupId);
      if (!data) return null;

      const lang = ctx.config.language || 'zh';
      if (lowerType === 'logo') {
        return (
          pickBestAsset(data.hdmovielogo, lang) ?? pickBestAsset(data.movielogo, lang) ?? null
        );
      }
      if (lowerType === 'clearart') {
        return pickBestAsset(data.hdmovieclearart, lang);
      }
      if (lowerType === 'banner') {
        return pickBestAsset(data.moviebanner, lang);
      }
      if (lowerType === 'thumb') {
        return pickBestAsset(data.moviethumb, lang);
      }
      return null;
    },
  },
};
