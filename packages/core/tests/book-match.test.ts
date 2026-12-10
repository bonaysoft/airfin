import { describe, expect, it } from 'vitest';
import { rankBookCandidates, type BookCandidateSource } from '../src';

describe('rankBookCandidates', () => {
  it.each(['Dune', '沙丘'])(
    '[spec: matching-1] uses the publication year to choose between books named %s',
    (title) => {
      const books: readonly BookCandidateSource[] = [
        { id: 'other-dune', title: 'Dune', localizedTitle: '沙丘', firstPublishYear: 1984 },
        {
          id: 'dune',
          title: 'Dune',
          localizedTitle: '沙丘',
          authors: ['Frank Herbert'],
          firstPublishYear: 1965,
        },
      ];

      const ranked = rankBookCandidates({ title, year: 1965 }, books);

      expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['dune', 'other-dune']);
      expect(ranked[0]).toEqual({
        candidate: {
          id: 'dune',
          names: [{ value: 'Dune', primary: true }, { value: '沙丘', primary: true }],
          year: 1965,
          type: 'book',
          credits: ['Frank Herbert'],
        },
        matchedName: { value: title, primary: true },
        yearMatched: true,
        typeMatched: true,
      });
      expect(ranked[1]?.matchedName).toEqual({ value: title, primary: true });
      expect(ranked[1]?.yearMatched).toBe(false);
    },
  );

  it('[spec: matching-4] matches only the catalog title when the localized title is absent', () => {
    const books = [{ id: 'dune', title: 'Dune', localizedTitle: null, firstPublishYear: null }];

    const [ranked] = rankBookCandidates({ title: '沙丘' }, books);

    expect(ranked?.candidate.names).toEqual([{ value: 'Dune', primary: true }]);
    expect(ranked?.candidate.year).toBeUndefined();
    expect(ranked?.matchedName).toBeUndefined();
  });
});
