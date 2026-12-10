import type { Guess } from './guess';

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
  yearMatched: boolean;
  typeMatched: boolean;
}

function normalizeName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function rankCandidates<Id>(
  guess: Guess,
  candidates: readonly Candidate<Id>[],
  options?: { type?: CandidateType },
): RankedCandidate<Id>[] {
  const title = normalizeName(guess.title);
  const scored = candidates.map((candidate, index) => {
    let matchedName: CandidateName | undefined;
    let nameWeight = 0;
    for (const name of candidate.names) {
      if (normalizeName(name.value) !== title) continue;
      const weight = 1 + (name.primary ? 1 : 0) + (name.locale ? 1 : 0);
      if (weight > nameWeight) {
        nameWeight = weight;
        matchedName = name;
      }
    }

    return {
      index,
      nameWeight,
      ranked: {
        candidate,
        matchedName,
        yearMatched: guess.year != null && guess.year === candidate.year,
        typeMatched: options?.type === candidate.type,
      },
    };
  });

  scored.sort(
    (a, b) =>
      b.nameWeight - a.nameWeight ||
      Number(b.ranked.yearMatched) - Number(a.ranked.yearMatched) ||
      Number(b.ranked.typeMatched) - Number(a.ranked.typeMatched) ||
      a.index - b.index,
  );
  return scored.map(({ ranked }) => ranked);
}
