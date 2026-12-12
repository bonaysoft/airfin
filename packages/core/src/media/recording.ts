import { toSimplified } from './han-simplified';
import { normalizeMatchName } from './match';
import { splitDashed } from './scan-path';
import { splitFeature } from './track';

interface RecordingInput {
  title: string;
  artists: readonly string[];
  durationMs?: number | null;
  isrcs?: readonly string[];
}

interface RecordingCandidate {
  id: string;
  title: string;
  names?: readonly string[];
  artists: readonly { name: string; names?: readonly string[] }[];
  durationMs?: number | null;
  isrcs?: readonly string[];
  disambiguation?: string | null;
}

function codes(values: readonly string[] = []): string[] {
  return values
    .map((value) => value.replace(/[-\s]/gu, '').toUpperCase())
    .filter((value) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/u.test(value));
}

function key(value: string): string {
  return normalizeMatchName(value.normalize('NFKC').replaceAll('&', 'and'));
}

function credit(value: string) {
  return splitFeature(value.normalize('NFKC').trim());
}

const VERSION =
  /\b(?:live|remix|mix|edit|demo|acoustic|unplugged|instrumental|off[ -]?vocals?|backing[ -]track|karaoke|cover|remaster(?:ed)?|alternate|re[ -]?record(?:ing|ed)|radio version|extended version)\b|现场|演唱会|翻唱|伴奏|不插电|混音|重录|纯音乐/iu;

function version(value: string): string {
  const text = toSimplified(value);
  if (!VERSION.test(text)) return '';
  const suffix = text.match(/[(\[]([^()[\]]+)[)\]]$/u)?.[1] ?? splitDashed(text)?.[1];
  return key(suffix && VERSION.test(suffix) ? suffix : text);
}

function matchesPerformance(input: RecordingInput, candidate: RecordingCandidate): boolean {
  const file = credit(input.title);
  const title = key(file.name);
  const primary = credit(candidate.title);
  const label = version(file.name);
  const note = version(candidate.disambiguation ?? '');
  if (!title || (note && note !== label)) return false;
  if ((version(primary.name) || note) !== label) return false;

  const artists = candidate.artists.map(({ name, names = [] }) => [name, ...names].map(key));
  if (primary.guest != null && artists.length === 1) artists.push([primary.guest]);
  const credits = input.artists.map(credit);
  const lineup = credits.flatMap(({ name, guest }) => (guest == null ? [key(name)] : [key(name), guest]));
  if (file.guest != null && lineup.length === 1) lineup.push(file.guest);
  if (!lineup.length || lineup.length !== artists.length) return false;
  if (!lineup.every((name, index) => !!name && artists[index]!.includes(name))) return false;

  const featured = [primary, file, ...credits].map(({ guest }) => guest);
  return [candidate.title, ...(candidate.names ?? [])].some((alias) => {
    const { name, guest } = credit(alias);
    if (key(name) !== title) return false;
    const guests = [...featured, guest].filter((value) => value != null);
    return !guests.length || artists.slice(1).some((names) => guests.every((g) => !!g && names.includes(g)));
  });
}

function agreesOnDuration(input: RecordingInput, candidate: RecordingCandidate, identified: boolean): boolean {
  const file = input.durationMs;
  const recording = candidate.durationMs;
  if (file != null && !(file > 0 && Number.isFinite(file))) return false;
  if (recording != null && !(recording > 0 && Number.isFinite(recording))) return false;
  return file == null || recording == null ? identified : Math.abs(file - recording) <= 2000;
}

/**
 * Return one recording ID, or null for conflicting or ambiguous evidence.
 * Supply artists in billing order and trusted aliases per artist. All valid
 * input ISRCs must identify the same recording. Missing durations require ISRC
 * evidence. Known durations must agree within two seconds.
 */
export function selectRecording(input: RecordingInput, candidates: readonly RecordingCandidate[]): string | null {
  const isrcs = new Set(codes(input.isrcs));
  const missing = new Set(isrcs);
  let match: string | null = null;
  for (const candidate of candidates) {
    if (!candidate.id.trim()) continue;
    if (isrcs.size) {
      const shared = codes(candidate.isrcs).filter((code) => isrcs.has(code));
      if (!shared.length) continue;
      for (const code of shared) missing.delete(code);
    }
    if (!agreesOnDuration(input, candidate, isrcs.size > 0) || !matchesPerformance(input, candidate)) {
      if (isrcs.size) return null;
      continue;
    }
    if (match !== null && match !== candidate.id) return null;
    match = candidate.id;
  }
  return missing.size ? null : match;
}
