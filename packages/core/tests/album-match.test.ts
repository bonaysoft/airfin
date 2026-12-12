import { describe, expect, it } from 'vitest';
import { normalizeMatchName, rankAlbumCandidates, type AlbumCandidateSource } from '../src';

describe('rankAlbumCandidates', () => {
  it.each(['后青春期的诗', '後青春期的詩'])(
    '[spec: matching-1] ranks the album named %s ahead of an unrelated album',
    (title) => {
      const names = [
        { value: '后青春期的诗', locale: 'zh-CN', primary: true },
        { value: '後青春期的詩', locale: 'zh-TW', primary: false },
      ] as const;
      const albums: readonly AlbumCandidateSource[] = [
        { id: 'other', title: '人生海海', releaseYear: 2008 },
        { id: 'poetry', title: '后青春期的诗', names, releaseYear: 2008 },
      ];

      const ranked = rankAlbumCandidates({ title, year: 2008 }, albums);

      expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['poetry', 'other']);
      expect(ranked[0]?.candidate.names).toEqual([{ value: '后青春期的诗', primary: true }, ...names]);
      expect(ranked[0]?.matchedName).toEqual(names[0]);
      expect(ranked[0]).toMatchObject({ yearMatched: true, typeMatched: true });
      expect(ranked[1]?.matchedName).toBeUndefined();
    },
  );

  it('[spec: matching-2] respects a display title marked as an alias by the album catalog', () => {
    const alias = { value: '三面夏娃', locale: 'zh', primary: false };
    const ranked = rankAlbumCandidates({ title: '三面夏娃' }, [
      { id: 'alias', title: '三面夏娃', names: [alias, { value: '3面夏娃', primary: true }] },
      { id: 'primary', title: '三面夏娃' },
    ]);
    expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['primary', 'alias']);
    expect(ranked[1]?.matchedName).toEqual(alias);
  });

  it.each(['3面夏娃', '三面夏娃'])(
    '[spec: matching-2] matches %s through the album title or a catalog name',
    (title) => {
      const albums: readonly AlbumCandidateSource[] = [
        { id: 'eve', title: '3面夏娃', names: [{ value: '三面夏娃' }] },
      ];

      const [ranked] = rankAlbumCandidates({ title }, albums);

      expect(ranked?.candidate.id).toBe('eve');
      expect(ranked?.matchedName?.value).toBe(title);
    },
  );

  it.each(['孙燕姿 同名专辑', '孫燕姿同名專輯'])(
    '[spec: matching-6] ranks the credited artist first among albums named %s',
    (title) => {
      const names = [{ value: '孙燕姿 同名专辑' }, { value: '孫燕姿同名專輯' }] as const;
      const albums: readonly AlbumCandidateSource[] = [
        { id: 'other', title: 'My Story' },
        {
          id: 'debut',
          title: 'Yan Zi',
          names,
          artist: '孫燕姿',
          artists: ['Stefanie Sun', '', ' '],
          releaseYear: null,
        },
        { id: 'same-name', title: 'Yan Zi', names, artist: 'Another Artist' },
      ];

      const ranked = rankAlbumCandidates({ title, creator: 'Another Artist' }, albums);

      expect(ranked.map(({ candidate }) => candidate.id)).toEqual(['same-name', 'debut', 'other']);
      expect(ranked[0]?.matchedName).toEqual(names[0]);
      expect(ranked[1]?.matchedName).toEqual(names[0]);
      expect(ranked[1]?.candidate.credits).toEqual(['孫燕姿', 'Stefanie Sun']);
      expect(ranked[1]?.candidate.year).toBeUndefined();
      expect(ranked[2]?.matchedName).toBeUndefined();
      expect(ranked.map(({ creditMatched }) => creditMatched)).toEqual([true, false, false]);
    },
  );

  it('[spec: matching-6] distinguishes Greatest Hits albums by artist', () => {
    const albums: readonly AlbumCandidateSource[] = [
      { id: 'queen', title: 'Greatest Hits', artist: 'Queen' },
      { id: 'unrelated', title: 'Rumours', artist: 'Fleetwood Mac' },
      { id: 'fleetwood-mac', title: 'Greatest Hits', artists: ['Fleetwood Mac'] },
    ];

    const ranked = rankAlbumCandidates({ title: 'Greatest Hits', creator: 'Fleetwood Mac' }, albums);

    expect(ranked.map(({ candidate, creditMatched }) => [candidate.id, creditMatched])).toEqual([
      ['fleetwood-mac', true],
      ['queen', false],
      ['unrelated', true],
    ]);
  });

  it.each([
    ['后青春期的诗 [Deluxe]', '后青春期的诗'],
    ['后青春期的诗', '后青春期的诗 [Deluxe]'],
    ['后青春期的诗: Deluxe', '后青春期的诗'],
  ])('[spec: matching-4] does not match %s to %s', (title, catalogTitle) => {
    const [ranked] = rankAlbumCandidates({ title }, [{ id: 'poetry', title: catalogTitle }]);

    expect(ranked?.candidate.id).toBe('poetry');
    expect(ranked?.matchedName).toBeUndefined();
  });

  it('[spec: matching-4] exposes the same equivalence to hosts without dropping edition words', () => {
    expect(normalizeMatchName('  張栢芝 Ａ-Ｂ.Ｃ！  ')).toBe('张柏芝abc');
    expect(normalizeMatchName(' [Deluxe] ')).toBe('deluxe');
    expect(normalizeMatchName('!?')).toBe('');
  });
});
