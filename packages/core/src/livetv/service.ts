import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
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
  skipped?: boolean;
  error?: string;
}

export interface LiveTvSyncOptions {
  minIntervalMs?: number;
  now?: number;
}

const MAX_PROGRAMS_PER_SOURCE = 2000;
const DELETE_CHUNK_SIZE = 50;
// D1 caps bound parameters at 100 per statement; 6 rows * <=12 columns stays safely under.
const INSERT_CHUNK_SIZE = 6;

function makeKeyCounter() {
  const counts = new Map<string, number>();
  return (base: string): string => {
    const idx = counts.get(base) ?? 0;
    counts.set(base, idx + 1);
    return `${base}#${idx}`;
  };
}

function shouldSkipSource(
  source: LiveTvSourceRow,
  now: number,
  minIntervalMs?: number,
): boolean {
  if (!minIntervalMs || minIntervalMs <= 0) return false;
  const lastAttemptAt =
    source.lastSyncedAt !== null
      ? Math.max(source.lastSyncedAt, source.lastError ? source.updatedAt : 0)
      : source.lastError
        ? source.updatedAt
        : null;
  return lastAttemptAt !== null && now - lastAttemptAt < minIntervalMs;
}

export async function syncLiveTvSource(
  db: JellyfinDatabase,
  source: LiveTvSourceRow,
  fetchFn: typeof fetch = (input, init) => globalThis.fetch(input, init),
  options?: LiveTvSyncOptions,
): Promise<LiveTvSyncResult> {
  const now = options?.now ?? Date.now();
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

      const existingRows = await db
        .select()
        .from(liveTvChannels)
        .where(and(eq(liveTvChannels.sourceId, source.id), isNull(liveTvChannels.deletedAt)))
        .orderBy(asc(liveTvChannels.sortOrder), asc(liveTvChannels.id));

      const nextExistingKey = makeKeyCounter();
      const existingByKey = new Map(
        existingRows.map((row) => [nextExistingKey(row.streamUrl), row]),
      );

      const nextIncomingKey = makeKeyCounter();
      const toInsert: Array<typeof liveTvChannels.$inferInsert> = [];
      const toUpdate: Array<{
        id: string;
        patch: {
          tvgId: string | null;
          number: string;
          name: string;
          groupName: string | null;
          logoUrl: string | null;
          streamUrl: string;
          sortOrder: number;
          updatedAt: number;
        };
      }> = [];

      for (let i = 0; i < parsed.channels.length; i++) {
        const ch = parsed.channels[i]!;
        const tvgId = ch.tvgId ?? null;
        const number = ch.number ?? String(i + 1);
        const groupName = ch.groupName ?? null;
        const logoUrl = ch.logoUrl ?? null;
        const key = nextIncomingKey(ch.streamUrl);
        const current = existingByKey.get(key);

        if (current) {
          existingByKey.delete(key);
          if (
            current.tvgId !== tvgId ||
            current.number !== number ||
            current.name !== ch.name ||
            current.groupName !== groupName ||
            current.logoUrl !== logoUrl ||
            current.streamUrl !== ch.streamUrl ||
            current.sortOrder !== i
          ) {
            toUpdate.push({
              id: current.id,
              patch: {
                tvgId,
                number,
                name: ch.name,
                groupName,
                logoUrl,
                streamUrl: ch.streamUrl,
                sortOrder: i,
                updatedAt: now,
              },
            });
          }
        } else {
          toInsert.push({
            id: generateId(),
            sourceId: source.id,
            tvgId,
            number,
            name: ch.name,
            groupName,
            logoUrl,
            streamUrl: ch.streamUrl,
            sortOrder: i,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const staleIds = Array.from(existingByKey.values(), (row) => row.id);
      for (let i = 0; i < staleIds.length; i += DELETE_CHUNK_SIZE) {
        const chunk = staleIds.slice(i, i + DELETE_CHUNK_SIZE);
        await db.delete(liveTvChannels).where(inArray(liveTvChannels.id, chunk));
      }

      for (const item of toUpdate) {
        await db
          .update(liveTvChannels)
          .set(item.patch)
          .where(eq(liveTvChannels.id, item.id));
      }

      for (let i = 0; i < toInsert.length; i += INSERT_CHUNK_SIZE) {
        await db.insert(liveTvChannels).values(toInsert.slice(i, i + INSERT_CHUNK_SIZE));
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

      const existingRows = await db
        .select()
        .from(liveTvPrograms)
        .where(and(eq(liveTvPrograms.sourceId, source.id), isNull(liveTvPrograms.deletedAt)))
        .orderBy(asc(liveTvPrograms.startAt), asc(liveTvPrograms.id));

      const nextExistingKey = makeKeyCounter();
      const existingByKey = new Map(
        existingRows.map((row) => [
          nextExistingKey(`${row.channelTvgId}\0${row.startAt}\0${row.endAt}`),
          row,
        ]),
      );

      const nextIncomingKey = makeKeyCounter();
      const toInsert: Array<typeof liveTvPrograms.$inferInsert> = [];
      const toUpdate: Array<{
        id: string;
        patch: {
          title: string;
          overview: string | null;
          category: string | null;
          iconUrl: string | null;
          updatedAt: number;
        };
      }> = [];

      for (const prog of programs) {
        const overview = prog.overview ?? null;
        const category = prog.category ?? null;
        const iconUrl = prog.iconUrl ?? null;
        const key = nextIncomingKey(`${prog.channelTvgId}\0${prog.startAt}\0${prog.endAt}`);
        const current = existingByKey.get(key);

        if (current) {
          existingByKey.delete(key);
          if (
            current.title !== prog.title ||
            current.overview !== overview ||
            current.category !== category ||
            current.iconUrl !== iconUrl
          ) {
            toUpdate.push({
              id: current.id,
              patch: {
                title: prog.title,
                overview,
                category,
                iconUrl,
                updatedAt: now,
              },
            });
          }
        } else {
          toInsert.push({
            id: generateId(),
            sourceId: source.id,
            channelTvgId: prog.channelTvgId,
            title: prog.title,
            overview,
            startAt: prog.startAt,
            endAt: prog.endAt,
            category,
            iconUrl,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const staleIds = Array.from(existingByKey.values(), (row) => row.id);
      for (let i = 0; i < staleIds.length; i += DELETE_CHUNK_SIZE) {
        const chunk = staleIds.slice(i, i + DELETE_CHUNK_SIZE);
        await db.delete(liveTvPrograms).where(inArray(liveTvPrograms.id, chunk));
      }

      for (const item of toUpdate) {
        await db
          .update(liveTvPrograms)
          .set(item.patch)
          .where(eq(liveTvPrograms.id, item.id));
      }

      for (let i = 0; i < toInsert.length; i += INSERT_CHUNK_SIZE) {
        await db.insert(liveTvPrograms).values(toInsert.slice(i, i + INSERT_CHUNK_SIZE));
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
  options?: LiveTvSyncOptions,
): Promise<LiveTvSyncResult[]> {
  const now = options?.now ?? Date.now();
  const sources = await db
    .select()
    .from(liveTvSources)
    .where(and(eq(liveTvSources.isEnabled, true), isNull(liveTvSources.deletedAt)));
  const m3uSources = sources.filter((s) => s.kind === 'm3u');
  const xmltvSources = sources.filter((s) => s.kind === 'xmltv');

  const results: LiveTvSyncResult[] = [];
  for (const s of [...m3uSources, ...xmltvSources]) {
    if (shouldSkipSource(s, now, options?.minIntervalMs)) {
      results.push({
        sourceId: s.id,
        kind: s.kind,
        channels: 0,
        programs: 0,
        skipped: true,
      });
      continue;
    }
    results.push(await syncLiveTvSource(db, s, fetchFn, { now }));
  }
  return results;
}
