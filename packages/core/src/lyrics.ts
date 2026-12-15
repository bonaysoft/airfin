// Lyrics a host supplies for its tracks. The core reports every track as having lyrics unless the
// host already knows it has none, because a host finds them on demand, from a sidecar .lrc, the
// file's tags or an outside service.
export interface LyricsProvider {
  // Which of these items the host knows have no lyrics.
  missing(itemIds: string[]): Promise<Set<string>>;
  // The lyrics of a stored file, as LRC or plain text, or null when it has none.
  read(fileId: string): Promise<{ text: string } | null>;
}

export interface LyricDto {
  Metadata: { IsSynced: boolean };
  Lyrics: Array<{ Text: string; Start?: number }>;
}

const TICKS_PER_MS = 10_000;
const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
const LEADING_STAMPS = /^(?:\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/;
const OFFSET = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/im;

function stampMs(minutes: string, seconds: string): number {
  const [whole = '0', fraction = ''] = seconds.replace(':', '.').split('.');
  return (
    Number(minutes) * 60_000 + Number(whole) * 1000 + Math.round(Number(`0.${fraction || '0'}`) * 1000)
  );
}

// Reads LRC into timed lines, or plain text into untimed ones. LRC's [offset:] moves every line
// earlier by that many milliseconds, and a line with several stamps repeats at each.
export function formatLyricDto(text: string): LyricDto {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const timed: Array<{ Text: string; Start: number }> = [];
  const offset = Number(OFFSET.exec(text)?.[1] ?? 0);
  for (const line of lines) {
    const stamps = LEADING_STAMPS.exec(line);
    if (!stamps) continue;
    const words = line.slice(stamps[0].length).trim();
    for (const [, minutes = '0', seconds = '0'] of stamps[0].matchAll(STAMP)) {
      timed.push({ Text: words, Start: Math.max(0, stampMs(minutes, seconds) - offset) * TICKS_PER_MS });
    }
  }
  if (timed.some((line) => line.Text)) {
    return { Metadata: { IsSynced: true }, Lyrics: timed.sort((a, b) => a.Start - b.Start) };
  }
  const plain = lines.map((line) => line.trimEnd());
  while (plain.length && !plain[0]?.trim()) plain.shift();
  while (plain.length && !plain.at(-1)?.trim()) plain.pop();
  return { Metadata: { IsSynced: false }, Lyrics: plain.map((line) => ({ Text: line })) };
}
