import type { Guess } from './guess';
import { rankCandidates, type Candidate, type CandidateName, type RankedCandidate } from './match';

export interface BookCandidateSource {
  id: string;
  title: string;
  localizedTitle?: string | null;
  authors?: readonly string[];
  firstPublishYear?: number | null;
}

/** Rank books by the title and localized title provided by the catalog. */
export function rankBookCandidates(
  guess: Guess,
  books: readonly BookCandidateSource[],
): RankedCandidate<string>[] {
  const candidates = books.map((book): Candidate => {
    const names: CandidateName[] = [{ value: book.title, primary: true }];
    if (book.localizedTitle) names.push({ value: book.localizedTitle, primary: true });

    return {
      id: book.id,
      names,
      year: book.firstPublishYear ?? undefined,
      type: 'book',
      credits: book.authors && [...book.authors],
    };
  });
  return rankCandidates(guess, candidates, { type: 'book' });
}
