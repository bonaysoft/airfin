import type { Guess } from './guess';
import { catalogNames, rankCandidates, type Candidate, type CandidateName, type RankedCandidate } from './match';

export interface BookCandidateSource {
  id: string;
  title: string;
  names?: readonly CandidateName[];
  localizedTitle?: string | null;
  authors?: readonly string[];
  firstPublishYear?: number | null;
}

/** Rank books by catalog names, retaining localized titles from older sources. */
export function rankBookCandidates(
  guess: Guess,
  books: readonly BookCandidateSource[],
): RankedCandidate<string>[] {
  const candidates = books.map((book): Candidate => {
    const names = catalogNames(book.title, book.names);
    if (book.localizedTitle && !names.some((name) => name.value === book.localizedTitle)) {
      names.push({ value: book.localizedTitle, primary: !book.names?.length });
    }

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
