import { describe, expect, it } from 'vitest';
import { rankCandidates, type Candidate, type Guess } from '../src';
import * as schema from '../src/schema';
import { createHost } from './helpers/host';

describe('rankCandidates', () => {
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
      { candidate: original, matchedName: originalName, yearMatched: true, typeMatched: false },
      { candidate: localized, matchedName: localizedName, yearMatched: false, typeMatched: false },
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
      { candidate: original, matchedName: matchingName, yearMatched: true, typeMatched: false },
      { candidate: remake, matchedName: primaryName, yearMatched: false, typeMatched: false },
    ]);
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

  it('[spec: matching-4] uses NFKC, case and whitespace while ignoring creator credits', () => {
    const guess: Guess = { title: '  ＡＢＣ\t传说  ', creator: 'The Director', year: null };
    const offeredName = { value: 'abc  传说' };
    const candidates: Candidate[] = [
      { id: 'script', names: [{ value: 'ABC 傳說' }], type: 'movie' },
      { id: 'suffix', names: [{ value: 'ABC 传说 [Remastered]' }], type: 'movie' },
      { id: 'creator', names: [{ value: 'Other Title' }], type: 'movie', credits: ['The Director'] },
      { id: 'offered', names: [offeredName], type: 'movie', credits: ['Another Director'] },
    ];

    const ranked = rankCandidates(guess, candidates);

    expect(ranked.map(({ candidate }) => candidate.id)).toEqual([
      'offered', 'script', 'suffix', 'creator',
    ]);
    expect(ranked.map(({ matchedName }) => matchedName)).toEqual([
      offeredName, undefined, undefined, undefined,
    ]);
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
