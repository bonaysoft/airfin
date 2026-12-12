import { describe, expect, it } from 'vitest';
import { selectRecording } from '../src';

describe('selectRecording [spec: matching-8]', () => {
  const input = { title: '布拉格广场', artists: ['蔡依林', '周杰伦'], durationMs: 240_000 } as const;
  const song = {
    id: 'recording',
    title: '布拉格廣場',
    names: ['Prague Square'],
    artists: [{ name: '蔡依林', names: ['Jolin Tsai'] }, { name: '周杰倫', names: ['Jay Chou'] }],
    durationMs: 242_000,
  } as const;
  const tagged = { ...input, isrcs: [' us-a1b-23-45678 '] };
  const identified = { ...song, isrcs: ['GBABC9912345', 'USA1B2345678'] };

  it('requires a single recording ID across releases, regardless of order or small timing differences', () => {
    const duplicate = { ...song, durationMs: 239_000, album: 'Compilation' };
    const other = { ...song, id: 'other', durationMs: input.durationMs };
    expect(selectRecording(input, [song, duplicate])).toBe(song.id);
    expect(selectRecording(input, [song, other])).toBeNull();
    expect(selectRecording(input, [other, song, other])).toBeNull();
    expect(selectRecording(input, [])).toBeNull();
    expect(selectRecording(input, [{ ...song, id: '  ' }])).toBeNull();
  });

  it('keeps only complete title and ordered artist matches through their own aliases', () => {
    const file = { ...input, title: 'Ｐｒａｇｕｅ Square', artists: ['jolin tsai', 'Jay Chou'] };
    const cover = { ...song, id: 'cover', artists: [{ name: 'A' }, song.artists[1]] };
    expect(selectRecording(file, [cover, song])).toBe(song.id);
    expect(selectRecording(file, [{ ...song, names: undefined }])).toBeNull();
    expect(selectRecording(file, [{ ...song, artists: [{ name: '蔡依林' }, song.artists[1]] }])).toBeNull();
  });

  it.each([
    { title: '布拉格广场 (feat. Jay Chou)', artists: ['蔡依林'] },
    { title: 'Prague Square', artists: ['Jolin Tsai ft. 周杰伦'] },
    { title: '布拉格广场（featuring 周杰伦）', artists: ['蔡依林', 'Jay Chou'] },
  ])('verifies featured credits in $title', (file) => {
    expect(selectRecording({ ...input, ...file }, [song])).toBe(song.id);
  });

  it('recognizes a credit in the catalog title and rejects a conflicting guest even through an alias', () => {
    const title = '布拉格廣場 (feat. 周杰倫)';
    expect(selectRecording(input, [{ ...song, title, artists: [song.artists[0]] }])).toBe(song.id);
    const conflict = { ...song, title: '布拉格廣場 feat. 别人' };
    expect(selectRecording({ ...input, title: 'Prague Square' }, [conflict])).toBeNull();
  });

  it.each([
    { artists: [] },
    { artists: ['蔡依林'] },
    { artists: ['周杰伦', '蔡依林'] },
    { artists: ['蔡依林', '蔡依林'] },
    { artists: ['蔡依林', '周杰伦', 'A'] },
    { title: '布拉格' },
    { title: '布拉格广场 ft. A' },
    { title: '布拉格广场 (Live)' },
    { title: '布拉格广场 (伴奏)' },
    { durationMs: 239_999 },
  ])('rejects conflicting evidence even with a matching ISRC %j', (change) => {
    expect(selectRecording({ ...tagged, ...change }, [identified])).toBeNull();
  });

  it.each([
    'live at Taipei', 'Acoustic', 'remaster', 'demo', 'Radio Edit', 'remix', 'cover', 'instrumental',
    'off vocal', 'off-vocals', 'backing track', 'backing-track', '不插电', '不插電版', 're-recorded',
    'rerecorded', 're-recording', '現場版', '翻唱',
  ])('does not accept an unmarked title for the %s performance', (disambiguation) => {
    expect(selectRecording(tagged, [{ ...identified, disambiguation }])).toBeNull();
  });

  it('requires names with letters or digits, including guests named by an alias', () => {
    const empty = { ...input, title: '?!' };
    expect(selectRecording(empty, [{ ...song, title: '...' }])).toBeNull();
    const alias = { ...song, names: ['Prague Square feat. A'] };
    expect(selectRecording({ ...input, title: 'Prague Square' }, [alias])).toBeNull();
    expect(selectRecording({ ...input, title: '布拉格广场 feat. 蔡依林' }, [song])).toBeNull();
  });

  it('matches a named guest among several credited artists', () => {
    const file = { ...input, artists: [...input.artists, 'R and B'] };
    const trio = { ...song, title: '布拉格廣場 (feat. Jay Chou) ', artists: [...song.artists, { name: 'Ｒ＆Ｂ' }] };
    expect(selectRecording(file, [trio])).toBe(song.id);
    expect(selectRecording({ ...file, title: '布拉格广场 (feat. Jay Chou)  ' }, [trio])).toBe(song.id);
    expect(selectRecording({ ...file, title: '布拉格广场 ft. 周杰伦' }, [trio])).toBe(song.id);
    expect(selectRecording({ ...file, title: '布拉格广场 ft. R and B' }, [trio])).toBeNull();
  });

  it('keeps the version when a catalog alias omits it', () => {
    const live = { ...song, title: '布拉格廣場 (Live)', names: ['布拉格廣場'], disambiguation: 'live' };
    expect(selectRecording(input, [live])).toBeNull();
    const file = { ...input, title: '布拉格广场 - Live' };
    expect(selectRecording(file, [live])).toBe(song.id);
    expect(selectRecording(file, [{ ...live, title: 'Song (Part I) (Live)' }])).toBeNull();
    const part = { ...live, title: 'Song (Part I) (Live)', names: ['布拉格广场 (Live)'] };
    expect(selectRecording(file, [part])).toBe(song.id);
    const alternate = { ...part, title: 'Live (Part I)', names: ['New Name (Part I)'], disambiguation: null };
    expect(selectRecording({ ...input, title: 'New Name (Part I)' }, [alternate])).toBeNull();
    expect(selectRecording(file, [{ ...live, disambiguation: 'remix' }])).toBeNull();
    expect(selectRecording({ ...input, title: '布拉格广场 [Live]' }, [live])).toBe(song.id);
  });

  it('requires independent confirmation of the exact mix named only by an alias', () => {
    const title = 'Teardrops on My Guitar';
    const mix = title + ' (radio single remix)';
    const file = { ...tagged, title: mix, artists: ['Taylor Swift'] };
    const recording = { ...identified, title, artists: [{ name: 'Taylor Swift' }], names: [mix] };
    const radio = { ...recording, disambiguation: 'radio single remix' };
    expect(selectRecording(file, [radio])).toBe(song.id);
    expect(selectRecording({ ...file, title }, [radio])).toBeNull();
    expect(selectRecording(file, [recording])).toBeNull();
    expect(selectRecording(file, [{ ...recording, disambiguation: 'club remix' }])).toBeNull();
    expect(selectRecording(file, [{ ...recording, title: title + ' (club remix)' }])).toBeNull();
  });

  it('requires all valid input codes to identify the same recording', () => {
    const file = { ...input, isrcs: [...tagged.isrcs, 'GBABC9912345'] };
    const first = { ...song, isrcs: tagged.isrcs };
    const second = { ...song, isrcs: ['GBABC9912345'] };
    expect(selectRecording(file, [identified])).toBe(song.id);
    expect(selectRecording(file, [first, second])).toBe(song.id);
    expect(selectRecording(file, [first])).toBeNull();
    expect(selectRecording(file, [identified, { ...first, durationMs: 1234 }])).toBeNull();
    expect(selectRecording(file, [first, { ...second, id: 'other' }])).toBeNull();
    expect(selectRecording(file, [identified, { ...second, id: 'other' }])).toBeNull();
  });

  it.each([null, undefined, 0, -1, Infinity, NaN])('needs two valid durations without an ISRC (%s)', (durationMs) => {
    expect(selectRecording({ ...input, durationMs }, [song])).toBeNull();
    expect(selectRecording(input, [{ ...song, durationMs }])).toBeNull();
  });

  it('accepts one normalized ISRC with missing durations but never chooses between IDs sharing one', () => {
    const file = { ...tagged, durationMs: null };
    const partial = { ...identified, durationMs: undefined };
    expect(selectRecording(file, [song, partial, identified])).toBe(song.id);
    expect(selectRecording(tagged, [partial])).toBe(song.id);
    const different = { ...song, id: 'other', isrcs: ['GBABC9912345'] };
    expect(selectRecording(tagged, [different, identified])).toBe(song.id);
    expect(selectRecording(tagged, [{ ...different, isrcs: [] }, identified])).toBe(song.id);
    expect(selectRecording(file, [{ ...identified, id: 'other' }, identified])).toBeNull();
  });

  it('does not substitute a text match for an absent or contradictory ISRC hit', () => {
    const conflict = { ...identified, title: 'Other', names: [] };
    const untagged = { ...song, id: 'other' };
    expect(selectRecording(tagged, [untagged])).toBeNull();
    expect(selectRecording(tagged, [conflict, untagged])).toBeNull();
    expect(selectRecording(tagged, [{ ...song, isrcs: ['GBABC9912345'] }])).toBeNull();
  });

  it.each([0, -1, Infinity, NaN])('never treats an invalid duration as a missing duration (%s)', (durationMs) => {
    const file = { ...tagged, durationMs: null };
    expect(selectRecording(file, [{ ...identified, durationMs }])).toBeNull();
    expect(selectRecording({ ...tagged, durationMs }, [{ ...identified, durationMs: null }])).toBeNull();
  });

  it.each(['', 'XUSA1B2345678', 'USA1B2345678X', '12ABC1234567', 'USABC123456', 'USABC123456X', 'US!BC1234567'])(
    'does not trust a malformed code "%s" in place of a duration',
    (code) => {
      const isrcs = [code];
      expect(selectRecording({ ...input, durationMs: null, isrcs }, [{ ...song, isrcs }])).toBeNull();
    },
  );
});
