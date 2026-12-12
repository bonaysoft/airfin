import { describe, expect, it } from 'vitest';
import { readBookGuess, rankBookCandidates, type BookCandidateSource } from '../src';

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
        creditMatched: false,
        yearMatched: true,
        typeMatched: true,
      });
      expect(ranked[1]?.matchedName).toEqual({ value: title, primary: true });
      expect(ranked[1]?.yearMatched).toBe(false);
    },
  );

  it('[spec: matching-6] ranks same-title books by author before year', () => {
    const books: readonly BookCandidateSource[] = [
      { id: 'austen', title: 'Persuasion', authors: ['Jane Austen'], firstPublishYear: 1817 },
      { id: 'carter', title: 'Persuasion', authors: ['Lee Hartley Carter'], firstPublishYear: 2019 },
    ];
    const guess = { title: 'Persuasion', year: 2019 };

    const withAuthor = rankBookCandidates({ ...guess, creator: 'Jane Austen' }, books);
    const withoutAuthor = rankBookCandidates(guess, books);

    expect(withAuthor.map(({ candidate, creditMatched, yearMatched }) => [
      candidate.id, creditMatched, yearMatched,
    ])).toEqual([['austen', true, false], ['carter', false, true]]);
    expect(withoutAuthor.map(({ candidate, creditMatched, yearMatched }) => [
      candidate.id, creditMatched, yearMatched,
    ])).toEqual([['carter', false, true], ['austen', false, false]]);
  });

  it('[spec: matching-4] matches only the catalog title when the localized title is absent', () => {
    const books = [{ id: 'dune', title: 'Dune', localizedTitle: null, firstPublishYear: null }];

    const [ranked] = rankBookCandidates({ title: '沙丘' }, books);

    expect(ranked?.candidate.names).toEqual([{ value: 'Dune', primary: true }]);
    expect(ranked?.candidate.year).toBeUndefined();
    expect(ranked?.matchedName).toBeUndefined();
  });

  it('[spec: matching-2] uses catalog name preferences without promoting a localized alias', () => {
    const alias = { value: '沙丘', locale: 'zh', primary: false };
    const books = [
      { id: 'alias', title: 'Dune', localizedTitle: '沙丘', names: [alias] },
      { id: 'primary', title: '沙丘' },
    ] as const;
    const ranked = rankBookCandidates({ title: '沙丘' }, books);
    expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['primary', 'alias']);
    expect(ranked[1]?.matchedName).toEqual(alias);
  });

  it('[spec: matching-2] respects a display title marked as an alias by the book catalog', () => {
    const alias = { value: '沙丘', locale: 'zh', primary: false };
    const ranked = rankBookCandidates({ title: '沙丘' }, [
      { id: 'alias', title: '沙丘', names: [alias, { value: 'Dune', primary: true }] },
      { id: 'primary', title: '沙丘' },
    ]);
    expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['primary', 'alias']);
    expect(ranked[1]?.matchedName).toEqual(alias);
  });

  it.each(['Dune - Frank Herbert - 1965', 'Frank Herbert - Dune - 1965'])(
    '[spec: matching-6] matches title, author and trailing year in %s',
    (name) => {
      const [result] = rankBookCandidates(readBookGuess(`${name}.epub`, ''), [
        { id: 'dune', title: 'Dune', authors: ['Frank Herbert'], firstPublishYear: 1965 },
      ]);
      expect(result).toMatchObject({ matchedName: { value: 'Dune' }, creditMatched: true, yearMatched: true });
    },
  );

  it.each(['1984 - George Orwell (1949)', 'George Orwell - 1984 (1949)', 'George Orwell - 1984 - 1949'])(
    '[spec: matching-6] matches the numeric title and distinct publication year in %s',
    (name) => {
      const [result] = rankBookCandidates(readBookGuess(name + '.epub', ''), [
        { id: 'orwell', title: '1984', authors: ['George Orwell'], firstPublishYear: 1949 },
      ]);
      expect(result).toMatchObject({ matchedName: { value: '1984' }, creditMatched: true, yearMatched: true });
    },
  );

  it('[spec: matching-6] reads a dashed year as a title only with the author on that same book', () => {
    const guess = readBookGuess('George Orwell - 1984.epub', '');
    const ranked = rankBookCandidates(guess, [
      { id: 'title-only', title: '1984', authors: ['Someone Else'] },
      { id: 'author-only', title: 'Animal Farm', authors: ['George Orwell'] },
      { id: 'both', title: '1984', authors: ['George Orwell'], firstPublishYear: 1984 },
    ]);
    expect(ranked[0]).toMatchObject({
      candidate: { id: 'both' }, matchedName: { value: '1984' }, creditMatched: true, yearMatched: false,
    });
    for (const result of ranked.slice(1)) {
      expect(result.matchedName).toBeUndefined();
      expect(result.creditMatched).toBe(false);
    }
  });

  it('[spec: matching-3] keeps a dashed publication year when the book title matches directly', () => {
    const [result] = rankBookCandidates(readBookGuess('Dune - 1965.epub', ''), [
      { id: 'dune', title: 'Dune', firstPublishYear: 1965 },
    ]);
    expect(result).toMatchObject({ matchedName: { value: 'Dune' }, creditMatched: false, yearMatched: true });
  });

  it('[spec: matching-6] requires both exact halves of an author-first book on the same candidate', () => {
    const guess = readBookGuess('Frank Herbert - Dune (1965).epub', '');
    const name = { value: 'Dune', locale: 'en' };
    const books = [
      { id: 'wrong-author', title: 'Dune', authors: ['Herbert'] },
      { id: 'wrong-title', title: 'Dune Messiah', authors: ['Frank Herbert'] },
      { id: 'direct', title: 'Frank Herbert', authors: ['Brian Herbert'] },
      { id: 'right', title: '沙丘', names: [name], authors: ['弗兰克', 'Frank Herbert'], firstPublishYear: 1965 },
    ];
    const ranked = rankBookCandidates(guess, books);
    expect(ranked.map(({ candidate, matchedName, creditMatched }) => [
      candidate.id, matchedName?.value, creditMatched,
    ])).toEqual([
      ['right', 'Dune', true],
      ['direct', 'Frank Herbert', false],
      ['wrong-author', undefined, false],
      ['wrong-title', undefined, false],
    ]);
    expect(ranked[0]).toMatchObject({ matchedName: name, yearMatched: true, typeMatched: true });
  });

  it.each(['Dune - Frank Herbert', 'Frank Herbert - Dune'])(
    '[spec: matching-6] takes the author folder as evidence for the order of %s',
    (folder) => {
      const guess = readBookGuess(`Audiobooks/Frank Herbert/${folder}/01.mp3`, '');
      expect(guess).toMatchObject({ title: 'Dune', creator: 'Frank Herbert', creatorExplicit: true });
      const [right, wrong] = rankBookCandidates(guess, [
        { id: 'wrong', title: 'Frank Herbert', authors: ['Dune'] },
        { id: 'right', title: 'Dune', authors: ['Frank Herbert'] },
      ]);
      expect(right).toMatchObject({
        candidate: { id: 'right' }, matchedName: { value: 'Dune' }, creditMatched: true,
      });
      expect(wrong?.matchedName).toBeUndefined();
      expect(wrong?.creditMatched).toBe(false);
    },
  );

  it('[spec: matching-6] leaves a pair reversible under an unrelated folder', () => {
    const guess = readBookGuess('Audiobooks/Classics/Frank Herbert - Dune/01.mp3', '');
    expect(guess.creatorExplicit).toBeUndefined();
    const [result] = rankBookCandidates(guess, [{ id: 'dune', title: 'Dune', authors: ['Frank Herbert'] }]);
    expect(result).toMatchObject({ matchedName: { value: 'Dune' }, creditMatched: true });
  });

  it.each([
    'Jane Austen - Pride and Prejudice',
    'Pride and Prejudice - Jane Austen',
    'Pride and Prejudice by Jane Austen',
  ])('[spec: matching-6] reads an early publication year after %s', (name) => {
    const guess = readBookGuess(`${name} - 1813.epub`, '');
    expect(guess).toEqual(readBookGuess(`${name} (1813).epub`, ''));
    const [result] = rankBookCandidates(guess, [
      { id: 'austen', title: 'Pride and Prejudice', authors: ['Jane Austen'], firstPublishYear: 1813 },
    ]);
    expect(result).toMatchObject({
      matchedName: { value: 'Pride and Prejudice' }, creditMatched: true, yearMatched: true,
    });
  });

  it('[spec: matching-6] keeps the direct match when both readings are supported', () => {
    const [result] = rankBookCandidates(readBookGuess('Dune - Frank Herbert.epub', ''), [{
      id: 'book', title: 'Dune', names: [{ value: 'Frank Herbert' }], authors: ['Frank Herbert', 'Dune'],
    }]);
    expect(result?.matchedName).toEqual({ value: 'Dune', primary: true });
    expect(result?.creditMatched).toBe(true);
  });

  it.each([
    ['George Orwell (1984).epub', '1984', 'George Orwell'],
    ['George Orwell . 1984.epub', '1984', 'George Orwell'],
    ['George Orwell -1984.epub', '1984', 'George Orwell'],
    ['George Orwell by Jane Austen - 1984.epub', '1984', 'George Orwell'],
    ['Audiobooks/Jane Austen/George Orwell - 1984/01.mp3', '1984', 'George Orwell'],
    ['Dune by Frank Herbert.epub', 'Frank Herbert', 'Dune'],
    ['Dune - Part One by Frank Herbert.epub', 'Frank Herbert', 'Dune - Part One'],
    ['The Three-Body Problem.epub', 'Body Problem', 'The Three'],
    ['Audiobooks/Frank Herbert/Dune/01.mp3', 'Frank Herbert', 'Dune'],
  ])('[spec: matching-4] does not reverse an unambiguous path %s', (path, title, author) => {
    const [result] = rankBookCandidates(readBookGuess(path, ''), [{ id: 'wrong', title, authors: [author] }]);
    expect(result?.matchedName).toBeUndefined();
    expect(result?.creditMatched).toBe(false);
  });
});
