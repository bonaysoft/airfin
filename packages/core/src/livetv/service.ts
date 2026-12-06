import { and, eq, isNull } from 'drizzle-orm';
import type { JellyfinDatabase } from '../db';
import { generateId } from '../ids';
import {
  liveTvChannels,
  liveTvPrograms,
  liveTvSources,
  type LiveTvSourceRow,
} from './schema';
import { parseM3u } from './m3u';
import { parseXmltv, readPossiblyGzippedText } from './xmltv';

export interface LiveTvSyncResult {
  sourceId: string;
  kind: string;
  channels: number;
  programs: number;
  error?: string;
}

const MAX_PROGRAMS_PER_SOURCE = 2000;

export async function syncLiveTvSource(
  db: JellyfinDatabase,
  source: LiveTvSourceRow,
  fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init),
): Promise<LiveTvSyncResult> {
  const now = Date.now();
  const headers: Record<string, string> = {};
  if (source.userAgent) headers['User-Agent'] = source.userAgent;

  try {
    const res = await fetchFn(source.url, { headers });
    if (!res.ok) {
      const err = `HTTP ${res.status} fetching ${source.url}`;
      await db
        .update(liveTvSources)
        .set({ lastError: err, updatedAt: now })
        .where(eq(liveTvSources.id, source.id));
      return { sourceId: source.id, kind: source.kind, channels: 0, programs: 0, error: err };
    }

    if (source.kind === 'm3u') {
      const text = await res.text();
      const parsed = parseM3u(text);

      await db.delete(liveTvChannels).where(eq(liveTvChannels.sourceId, source.id));

      for (let i = 0; i < parsed.channels.length; i++) {
        const ch = parsed.channels[i]!;
        await db.insert(liveTvChannels).values({
          id: generateId(),
          sourceId: source.id,
          tvgId: ch.tvgId ?? null,
          number: ch.number ?? String(i + 1),
          name: ch.name,
          groupName: ch.groupName ?? null,
          logoUrl: ch.logoUrl ?? null,
          streamUrl: ch.streamUrl,
          sortOrder: i,
          createdAt: now,
          updatedAt: now,
        });
      }

      await db
        .update(liveTvSources)
        .set({ lastSyncedAt: now, lastError: null, updatedAt: now })
        .where(eq(liveTvSources.id, source.id));

      return {
        sourceId: source.id,
        kind: 'm3u',
        channels: parsed.channels.length,
        programs: 0,
      };
    }

    if (source.kind === 'xmltv') {
      const xml = await readPossiblyGzippedText(res, source.url);
      const allChannels = await db
        .select({ tvgId: liveTvChannels.tvgId, name: liveTvChannels.name })
        .from(liveTvChannels)
        .where(isNull(liveTvChannels.deletedAt));
      const allowedIds = new Set<string>();
      for (const ch of allChannels) {
        if (ch.tvgId) {
          allowedIds.add(ch.tvgId);
          const base = ch.tvgId.split('@')[0]?.trim();
          if (base) allowedIds.add(base);
        }
        if (ch.name) allowedIds.add(ch.name);
      }

      const programs = parseXmltv(xml, {
        allowedTvgIds: allowedIds.size > 0 ? allowedIds : undefined,
        windowStartMs: now - 6 * 3_600_000,
        windowEndMs: now + 48 * 3_600_000,
      }).slice(0, MAX_PROGRAMS_PER_SOURCE);

      await db.delete(liveTvPrograms).where(eq(liveTvPrograms.sourceId, source.id));

      for (const prog of programs) {
        await db.insert(liveTvPrograms).values({
          id: generateId(),
          sourceId: source.id,
          channelTvgId: prog.channelTvgId,
          title: prog.title,
          overview: prog.overview ?? null,
          startAt: prog.startAt,
          endAt: prog.endAt,
          category: prog.category ?? null,
          iconUrl: prog.iconUrl ?? null,
          createdAt: now,
          updatedAt: now,
        });
      }

      await db
        .update(liveTvSources)
        .set({ lastSyncedAt: now, lastError: null, updatedAt: now })
        .where(eq(liveTvSources.id, source.id));

      return {
        sourceId: source.id,
        kind: 'xmltv',
        channels: 0,
        programs: programs.length,
      };
    }

    return { sourceId: source.id, kind: source.kind, channels: 0, programs: 0 };
  } catch (err) {
    const msg = (err as Error).message || 'Live TV sync failed';
    await db
      .update(liveTvSources)
      .set({ lastError: msg, updatedAt: now })
      .where(eq(liveTvSources.id, source.id));
    return { sourceId: source.id, kind: source.kind, channels: 0, programs: 0, error: msg };
  }
}

export async function syncAllLiveTv(
  db: JellyfinDatabase,
  fetchFn?: typeof fetch,
): Promise<LiveTvSyncResult[]> {
  const sources = await db.select().from(liveTvSources).where(and(eq(liveTvSources.isEnabled, true), isNull(liveTvSources.deletedAt)));
  const m3uSources = sources.filter((s) => s.kind === 'm3u');
  const xmltvSources = sources.filter((s) => s.kind === 'xmltv');

  const results: LiveTvSyncResult[] = [];
  for (const s of m3uSources) {
    results.push(await syncLiveTvSource(db, s, fetchFn));
  }
  for (const s of xmltvSources) {
    results.push(await syncLiveTvSource(db, s, fetchFn));
  }
  return results;
}
