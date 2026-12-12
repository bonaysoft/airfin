import type { Guess } from './guess';
import { toSimplified } from './han-simplified';

export interface CandidateName {
  value: string;
  locale?: string;
  primary?: boolean;
}

export type CandidateType = 'movie' | 'series' | 'album' | 'book';

export interface Candidate<Id = string> {
  id: Id;
  names: CandidateName[];
  year?: number;
  type: CandidateType;
  credits?: string[];
}

export interface RankedCandidate<Id = string> {
  candidate: Candidate<Id>;
  matchedName?: CandidateName;
  creditMatched: boolean;
  yearMatched: boolean;
  typeMatched: boolean;
}

/** Comparison key for titles and credits. An empty key matches nothing. */
export function normalizeMatchName(value: string): string {
  const folded = toSimplified(value.normalize('NFKC').toLowerCase());
  return folded.replace(/[^\p{L}\p{Nd}]/gu, '');
}

function compareNamePreference(a: CandidateName | undefined, b: CandidateName | undefined): number {
  return (
    Number(Boolean(b?.primary)) - Number(Boolean(a?.primary)) ||
    Number(Boolean(b?.locale)) - Number(Boolean(a?.locale))
  );
}

export function catalogNames(title: string, names?: readonly CandidateName[]): CandidateName[] {
  if (names?.some((name) => name.value === title && name.primary === false)) return [...names];
  return [{ value: title, primary: true }, ...(names ?? [])];
}

function matchingName(names: CandidateName[], title: string): CandidateName | undefined {
  if (!title) return;
  let best: CandidateName | undefined;
  for (const name of names) {
    if (normalizeMatchName(name.value) !== title) continue;
    if (!best || compareNamePreference(name, best) < 0) best = name;
  }
  return best;
}

function matchesCredit(credits: string[] | undefined, creator: string): boolean {
  return !!creator && !!credits?.some((credit) => normalizeMatchName(credit) === creator);
}

export function rankCandidates<Id>(
  guess: Guess,
  candidates: readonly Candidate<Id>[],
  options?: { type?: CandidateType },
): RankedCandidate<Id>[] {
  const title = normalizeMatchName(guess.title);
  const creator = normalizeMatchName(guess.creator ?? '');
  const reversedTitle = creator || (guess.yearMayBeTitle && guess.year != null ? String(guess.year) : '');
  const scored = candidates.map((candidate, index) => {
    let matchedName = matchingName(candidate.names, title);
    let creditMatched = matchesCredit(candidate.credits, creator);
    let yearMatched = guess.year != null && guess.year === candidate.year;
    if (
      candidate.type === 'book' &&
      !guess.creatorExplicit &&
      reversedTitle &&
      !(matchedName && creditMatched) &&
      matchesCredit(candidate.credits, title)
    ) {
      const reversed = matchingName(candidate.names, reversedTitle);
      if (reversed) {
        matchedName = reversed;
        creditMatched = true;
        if (!creator) yearMatched = false;
      }
    }

    return {
      index,
      ranked: {
        candidate,
        matchedName,
        creditMatched,
        yearMatched,
        typeMatched: options?.type === candidate.type,
      },
    };
  });

  scored.sort(
    (a, b) =>
      Number(Boolean(b.ranked.matchedName)) - Number(Boolean(a.ranked.matchedName)) ||
      Number(b.ranked.creditMatched) - Number(a.ranked.creditMatched) ||
      Number(b.ranked.yearMatched) - Number(a.ranked.yearMatched) ||
      compareNamePreference(a.ranked.matchedName, b.ranked.matchedName) ||
      Number(b.ranked.typeMatched) - Number(a.ranked.typeMatched) ||
      a.index - b.index,
  );
  return scored.map(({ ranked }) => ranked);
}
