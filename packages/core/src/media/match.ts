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

function normalizeName(value: string): string {
  const folded = toSimplified(value.normalize('NFKC').toLowerCase());
  return folded.replace(/[^\p{L}\p{Nd}]/gu, '');
}

function compareNamePreference(a: CandidateName | undefined, b: CandidateName | undefined): number {
  return (
    Number(Boolean(b?.primary)) - Number(Boolean(a?.primary)) ||
    Number(Boolean(b?.locale)) - Number(Boolean(a?.locale))
  );
}

export function rankCandidates<Id>(
  guess: Guess,
  candidates: readonly Candidate<Id>[],
  options?: { type?: CandidateType },
): RankedCandidate<Id>[] {
  const title = normalizeName(guess.title);
  const creator = normalizeName(guess.creator ?? '');
  const scored = candidates.map((candidate, index) => {
    let matchedName: CandidateName | undefined;
    for (const name of candidate.names) {
      if (!title || normalizeName(name.value) !== title) continue;
      if (!matchedName || compareNamePreference(name, matchedName) < 0) {
        matchedName = name;
      }
    }

    return {
      index,
      ranked: {
        candidate,
        matchedName,
        creditMatched:
          creator !== '' && (candidate.credits?.some((credit) => normalizeName(credit) === creator) ?? false),
        yearMatched: guess.year != null && guess.year === candidate.year,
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
