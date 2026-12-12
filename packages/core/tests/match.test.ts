import { describe, expect, it } from 'vitest';
import { rankAlbumCandidates, rankBookCandidates, rankCandidates, type Candidate, type Guess } from '../src';
import * as schema from '../src/schema';
import { createHost } from './helpers/host';

describe('rankCandidates', () => {
  it.each([['books', rankBookCandidates], ['albums', rankAlbumCandidates]] as const)(
    '[spec: matching-2] %s retain the catalog display name when its primary flag is omitted',
    (_kind, rank) => {
      const alias = { value: '沙丘', locale: 'zh' };
      const names = [alias, { value: 'Dune', primary: true }];
      const ranked = rank({ title: '沙丘' }, [
        { id: 'alias', title: '沙丘', names },
        { id: 'preferred', title: '沙丘' },
      ]);

      expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['preferred', 'alias']);
      expect(ranked[1]?.candidate.names).toEqual(names);
      expect(ranked[1]?.matchedName).toEqual(alias);
    },
  );

  it('[spec: matching-1] orders by name, year, type and then the order from the catalog', () => {
    const guess = { title: 'The Thing', year: 1982 };
    const candidates: readonly Candidate[] = [
      { id: 'remake', names: [{ value: 'The Thing' }], year: 2011, type: 'movie' },
      {
        id: 'different-title',
        names: [{ value: 'Another Film', primary: true }],
        year: 1982,
        type: 'movie',
      },
      { id: 'other-type', names: [{ value: 'The Thing' }], year: 1982, type: 'series' },
      { id: 'first-match', names: [{ value: 'The Thing' }], year: 1982, type: 'movie' },
      { id: 'second-match', names: [{ value: 'The Thing' }], year: 1982, type: 'movie' },
    ];

    const ranked = rankCandidates(guess, candidates, { type: 'movie' });

    expect(ranked.map(({ candidate }) => candidate.id)).toEqual([
      'first-match',
      'second-match',
      'other-type',
      'remake',
      'different-title',
    ]);
    expect(ranked.map(({ yearMatched, typeMatched }) => [yearMatched, typeMatched])).toEqual([
      [true, true],
      [true, true],
      [true, false],
      [false, true],
      [true, true],
    ]);
  });

  it('[spec: matching-2] favors a year match through an original name over a localized name', () => {
    const originalName = { value: 'Arrival' };
    const localizedName = { value: 'Arrival', locale: 'en-US' };
    const original: Candidate<number> = {
      id: 1,
      names: [{ value: '降临', locale: 'zh-CN', primary: true }, originalName],
      year: 2016,
      type: 'movie',
    };
    const localized: Candidate<number> = {
      id: 2,
      names: [originalName, localizedName],
      year: 2018,
      type: 'movie',
    };

    const ranked = rankCandidates({ title: 'Arrival', year: 2016 }, [localized, original]);

    expect(ranked).toEqual([
      {
        candidate: original,
        matchedName: originalName,
        creditMatched: false,
        yearMatched: true,
        typeMatched: false,
      },
      {
        candidate: localized,
        matchedName: localizedName,
        creditMatched: false,
        yearMatched: false,
        typeMatched: false,
      },
    ]);
  });

  it('[spec: matching-2] compares primary before locale when there is no year', () => {
    const alias = { value: 'Arrival' };
    const primary = { value: 'Arrival', primary: true };
    const localized = { value: 'Arrival', locale: 'en-US' };
    const localizedPrimary = { ...localized, primary: true };
    const candidates: Candidate[] = [
      { id: 'alias', names: [alias], type: 'movie' },
      { id: 'localized', names: [alias, localized], type: 'movie' },
      { id: 'primary', names: [alias, localized, primary], type: 'movie' },
      { id: 'localized-primary', names: [alias, primary, localizedPrimary], type: 'movie' },
    ];

    const ranked = rankCandidates({ title: 'Arrival' }, candidates);

    expect(ranked.map(({ matchedName }) => matchedName)).toEqual([
      localizedPrimary, primary, localized, alias,
    ]);
    expect(ranked.every(({ yearMatched }) => !yearMatched)).toBe(true);
  });

  it('[spec: matching-1] favors a same-name year match over a primary name from another year', () => {
    const matchingName = { value: 'The Thing' };
    const primaryName = { value: 'The Thing', primary: true };
    const remake: Candidate = { id: 'remake', names: [primaryName], year: 2011, type: 'movie' };
    const original: Candidate = { id: 'original', names: [matchingName], year: 1982, type: 'movie' };

    const ranked = rankCandidates({ title: 'The Thing', year: 1982 }, [remake, original]);

    expect(ranked).toEqual([
      {
        candidate: original,
        matchedName: matchingName,
        creditMatched: false,
        yearMatched: true,
        typeMatched: false,
      },
      {
        candidate: remake,
        matchedName: primaryName,
        creditMatched: false,
        yearMatched: false,
        typeMatched: false,
      },
    ]);
  });

  it('[spec: matching-6] ranks a full maker match ahead of a year match for the same name', () => {
    const name = { value: 'In Concert' };
    const yearMatch: Candidate = {
      id: 'year',
      names: [name],
      type: 'album',
      credits: ['Artist One & Friends', 'Artist'],
      year: 2024,
    };
    const makerMatch: Candidate = {
      id: 'maker',
      names: [name],
      type: 'album',
      credits: ['Guest Artist', 'Artist One'],
      year: 2020,
    };

    const guess = { title: 'In Concert', creator: ' ＡＲＴＩＳＴ－ＯＮＥ ', year: 2024 };
    const ranked = rankCandidates(guess, [yearMatch, makerMatch]);

    expect(ranked).toEqual([
      { candidate: makerMatch, matchedName: name, creditMatched: true, yearMatched: false, typeMatched: false },
      { candidate: yearMatch, matchedName: name, creditMatched: false, yearMatched: true, typeMatched: false },
    ]);
  });

  it('[spec: matching-6] ranks the named artist first among three Greatest Hits candidates', () => {
    const candidates: Candidate[] = ['First Artist', 'Second Artist', 'Third Artist'].map((artist) => ({
      id: artist,
      names: [{ value: 'Greatest Hits' }],
      type: 'album',
      credits: [artist],
    }));

    const ranked = rankCandidates({ title: 'Greatest Hits', creator: 'Third Artist' }, candidates);

    expect(ranked.map(({ candidate, creditMatched }) => [candidate.id, creditMatched])).toEqual([
      ['Third Artist', true],
      ['First Artist', false],
      ['Second Artist', false],
    ]);
  });

  it.each([{}, { creator: null }, { creator: '' }, { creator: '!? +　' }])(
    '[spec: matching-6] keeps the previous order when the guess names no maker (%j)',
    (creatorGuess) => {
      const name = { value: 'In Concert' };
      const candidates: Candidate[] = [
        { id: 'older', names: [name], type: 'album', credits: [''], year: 2020 },
        { id: 'first', names: [name], type: 'album', credits: ['!?'], year: 2024 },
        { id: 'second', names: [name], type: 'album', credits: ['Other Artist'], year: 2024 },
      ];

      const ranked = rankCandidates({ title: 'In Concert', year: 2024, ...creatorGuess }, candidates);

      expect(ranked.map(({ candidate, creditMatched }) => [candidate.id, creditMatched])).toEqual([
        ['first', false],
        ['second', false],
        ['older', false],
      ]);
    },
  );

  it.each([
    ['后青春期的诗', '後青春期的詩'],
    ['後青春期的詩', '后青春期的诗'],
    ['心太软', '心太軟'],
    ['心太軟', '心太软'],
    ['任贤齐', '任賢齊'],
    ['張栢芝', '张柏芝'],
  ])('[spec: matching-4] matches %s to %s across the two scripts', (title, name) => {
    const offered = { value: name, primary: true };
    const [ranked] = rankCandidates({ title, creator: null, year: null }, [
      { id: 'other', names: [{ value: 'Something Else' }], type: 'album' },
      { id: 'named', names: [offered], type: 'album' },
    ]);

    expect(ranked?.candidate.id).toBe('named');
    expect(ranked?.matchedName).toBe(offered);
  });

  it('[spec: matching-4] matches F.I.R. and 飞儿乐团 through the catalogue names and punctuation', () => {
    const songs: Candidate = {
      id: 'fir',
      names: [{ value: 'F.I.R.' }, { value: '飞儿乐团' }],
      type: 'album',
    };

    for (const title of ['飞儿乐团', 'F.I.R', 'f i r']) {
      const [ranked] = rankCandidates({ title }, [songs]);
      expect(ranked?.candidate.id, title).toBe('fir');
      expect(ranked?.matchedName, title).toBeDefined();
    }
  });

  it.each([
    ['The.Zone of Interest', 'The Zone of Interest'],
    ['The Zone of Interest', 'The.Zone of Interest'],
    ['The．Zone　of　Interest', 'The Zone of Interest'],
  ])('[spec: matching-4] matches %s to %s', (title, name) => {
    const offeredName = { value: name };
    const candidate: Candidate = { id: 'film', names: [offeredName], type: 'movie' };

    const [ranked] = rankCandidates({ title }, [candidate]);

    expect(ranked?.matchedName).toBe(offeredName);
  });

  it('[spec: matching-4] matches no name when the guess title contains no letters or digits', () => {
    const candidates: Candidate[] = [
      { id: 'punctuation', names: [{ value: '...' }], type: 'movie' },
      { id: 'symbols', names: [{ value: '!? +　' }], type: 'movie' },
      { id: 'empty', names: [{ value: '' }], type: 'movie' },
      { id: 'named', names: [{ value: 'The Zone of Interest' }], type: 'movie' },
    ];

    const ranked = rankCandidates({ title: '...' }, candidates);

    expect(ranked.map(({ matchedName }) => matchedName)).toEqual([
      undefined, undefined, undefined, undefined,
    ]);
  });

  it('[spec: matching-4] normalizes titles and reports name and maker matches separately', () => {
    const guess: Guess = { title: '  ＡＢＣ\t传说  ', creator: 'The Director', year: null };
    const offeredName = { value: 'abc  传说' };
    const candidates: Candidate[] = [
      { id: 'japanese', names: [{ value: 'ABC 伝説' }], type: 'movie' },
      { id: 'suffix', names: [{ value: 'ABC 传说 [Remastered]' }], type: 'movie' },
      { id: 'creator', names: [{ value: 'Other Title' }], type: 'movie', credits: ['The Director'] },
      { id: 'offered', names: [offeredName], type: 'movie', credits: ['Another Director'] },
    ];

    const ranked = rankCandidates(guess, candidates);

    expect(ranked.map(({ candidate }) => candidate.id)).toEqual([
      'offered', 'creator', 'japanese', 'suffix',
    ]);
    expect(ranked.map(({ matchedName }) => matchedName)).toEqual([
      offeredName, undefined, undefined, undefined,
    ]);
    expect(ranked.map(({ creditMatched }) => creditMatched)).toEqual([false, true, false, false]);
  });
});

describe('catalog scan matching', () => {
  it('[spec: matching-5] files a movie under its path when no candidate names it', async () => {
    const host = await createHost({
      basePath: '/jellyfin',
      tmdbFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/search/movie')) {
          return Response.json({ results: [{ id: 1, title: 'Another Film', release_date: '2016-09-01' }] });
        }
        return Response.json({ id: 1, title: 'Another Film' });
      },
    });
    await host.addLibrary('lib-movies', 'movies');
    const [library] = await host.db.select().from(schema.libraries);

    const result = await host.catalog.upsertFile(library!, {
      remoteId: 'arrival-file',
      name: 'Arrival (2016).mkv',
      path: 'Movies/Arrival (2016).mkv',
      size: 10,
    });
    expect(result).toBe('added');

    const [file] = await host.db.select().from(schema.mediaFiles);
    expect(await host.catalog.getItem(file!.itemId)).toMatchObject({ title: 'Arrival', year: 2016 });
    expect(await host.db.select().from(schema.mediaItemExternalIds)).toEqual([]);
    expect(host.tmdbCalls.map((url) => new URL(url).pathname)).toEqual(['/3/search/movie']);
  });

  it('identifies a scanned episode through the best series candidate', async () => {
    const host = await createHost({
      basePath: '/jellyfin',
      tmdbFetch: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/search/tv')) {
          return Response.json({
            results: [
              { id: 1, name: 'Severance', first_air_date: '2010-01-01' },
              { id: 2, name: 'Severance', first_air_date: '2022-02-18' },
            ],
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    await host.addLibrary('lib-shows', 'tvshows');
    const [library] = await host.db.select().from(schema.libraries);

    const result = await host.catalog.upsertFile(library!, {
      remoteId: 'episode-file',
      name: 'S01E01.mkv',
      path: 'Shows/Severance (2022)/Season 01/S01E01.mkv',
      size: 10,
    });
    expect(result).toBe('added');

    const [externalId] = await host.db.select().from(schema.mediaItemExternalIds);
    expect(externalId).toMatchObject({ externalId: '2' });
    expect(await host.catalog.getItem(externalId!.itemId)).toMatchObject({ type: 'Series', year: 2022 });
  });
});
