import { eq } from 'drizzle-orm';
import { mediaItems, type MediaItemRow } from '../db';
import type { AirfinPlugin, MediaSegmentDto } from './types';

export interface IntroSkipperConfig extends Record<string, unknown> {
  apiBaseUrl: string;
}

const DEFAULT_CONFIG: IntroSkipperConfig = {
  apiBaseUrl: 'https://api.introdb.app',
};

const INTRODB_CACHE_TTL = 86_400 * 7; // 7 days
const TICKS_PER_SECOND = 10_000_000;

interface IntroDbSegment {
  type?: string;
  start_sec?: number;
  end_sec?: number;
  start_ms?: number;
  end_ms?: number;
}

interface IntroDbResponse {
  intro?: { start_sec?: number; end_sec?: number; start_ms?: number; end_ms?: number };
  recap?: { start_sec?: number; end_sec?: number; start_ms?: number; end_ms?: number };
  outro?: { start_sec?: number; end_sec?: number; start_ms?: number; end_ms?: number };
  segments?: IntroDbSegment[];
}

function normalizeConfig(raw: unknown): IntroSkipperConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const url = typeof obj['apiBaseUrl'] === 'string' ? obj['apiBaseUrl'].trim().replace(/\/+$/, '') : '';
  return {
    apiBaseUrl: url || DEFAULT_CONFIG.apiBaseUrl,
  };
}

function toTicks(sec?: number, ms?: number): number | null {
  if (typeof ms === 'number' && Number.isFinite(ms)) return Math.round(ms * 10_000);
  if (typeof sec === 'number' && Number.isFinite(sec)) return Math.round(sec * TICKS_PER_SECOND);
  return null;
}

function mapSegmentType(raw?: string): MediaSegmentDto['Type'] {
  const lower = (raw || '').toLowerCase();
  if (lower === 'intro') return 'Intro';
  if (lower === 'outro' || lower === 'credits') return 'Outro';
  if (lower === 'recap') return 'Recap';
  if (lower === 'preview') return 'Preview';
  return 'Unknown';
}

export const introSkipperPlugin: AirfinPlugin<IntroSkipperConfig> = {
  id: 'intro-skipper',
  name: 'IntroDB Skip Intro',
  version: '1.0.0',
  category: 'General',
  description:
    'Provides Jellyfin 10.10 MediaSegments (Intro / Recap / Outro) via IntroDB timestamps without FFmpeg.',
  defaultInstalled: false,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'apiBaseUrl',
      label: 'IntroDB API Base URL',
      type: 'text',
      placeholder: 'https://api.introdb.app',
    },
  ],
  normalizeConfig,
  hooks: {
    async getMediaSegments(ctx, item: MediaItemRow): Promise<MediaSegmentDto[]> {
      if (item.type !== 'Episode' || !item.seriesId || item.seasonNumber == null || item.episodeNumber == null) {
        return [];
      }

      const [series] = await ctx.db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, item.seriesId))
        .limit(1);

      const imdbId = series?.imdbId || item.imdbId;
      const tmdbId = series?.tmdbId;
      if (!imdbId && !tmdbId) return [];

      const queryKey = imdbId
        ? `imdb_id=${encodeURIComponent(imdbId)}`
        : `tmdb_id=${encodeURIComponent(String(tmdbId))}`;
      const cacheKey = `introdb:v1:${queryKey}:s${item.seasonNumber}e${item.episodeNumber}`;

      let data: IntroDbResponse | null = null;
      if (ctx.kv) {
        const cached = await ctx.kv.get(cacheKey);
        if (cached) {
          try {
            data = JSON.parse(cached) as IntroDbResponse;
          } catch {
            data = null;
          }
        }
      }

      if (!data) {
        const url = `${ctx.config.apiBaseUrl}/segments?${queryKey}&season=${item.seasonNumber}&episode=${item.episodeNumber}`;
        const res = await ctx.fetchFn(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) return [];
        data = (await res.json()) as IntroDbResponse;
        if (ctx.kv) {
          await ctx.kv.put(cacheKey, JSON.stringify(data), { expirationTtl: INTRODB_CACHE_TTL });
        }
      }

      const segments: MediaSegmentDto[] = [];
      const addSeg = (type: MediaSegmentDto['Type'], s?: { start_sec?: number; end_sec?: number; start_ms?: number; end_ms?: number }) => {
        if (!s) return;
        const startTicks = toTicks(s.start_sec, s.start_ms);
        const endTicks = toTicks(s.end_sec, s.end_ms);
        if (startTicks !== null && endTicks !== null && endTicks > startTicks) {
          segments.push({
            Id: `${item.id}-${type.toLowerCase()}-${startTicks}`,
            ItemId: item.id,
            Type: type,
            StartTicks: startTicks,
            EndTicks: endTicks,
          });
        }
      };

      addSeg('Intro', data.intro);
      addSeg('Recap', data.recap);
      addSeg('Outro', data.outro);

      if (Array.isArray(data.segments)) {
        for (const seg of data.segments) {
          addSeg(mapSegmentType(seg.type), seg);
        }
      }

      return segments;
    },
  },
};
