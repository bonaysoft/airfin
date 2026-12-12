import { describe, expect, it } from 'vitest';
import { matchTrackName } from '../src';

describe('matchTrackName [spec: matching-7]', () => {
  const artists = ['蔡依林', 'Jolin Tsai'] as const;
  const track = { title: '布拉格廣場', names: ['Prague Square'], artists: ['蔡依林', '周杰倫'] } as const;

  it.each([
    ['布拉格广场', '布拉格廣場'],
    ['Ｒ＆Ｂ [2004 Remastered]', 'R and B'],
    ['22', '22 (Remaster)'],
    ['Song - Part II', 'Song: Part II'],
  ])('matches the complete title %s without position evidence', (title, catalog) => {
    expect(matchTrackName({ title, positionMatched: false }, { title: catalog })).toBe(true);
  });

  it.each(['Jolin Tsai – Prague Square', '蔡依林 - 布拉格广场', '布拉格廣場 (Remastered)'])(
    'uses trusted album and track names for %s without a matching number',
    (title) => {
      expect(matchTrackName({ title, artists, positionMatched: false }, track)).toBe(true);
    },
  );

  it('accepts the track artist on a compilation', () => {
    expect(matchTrackName({ title: '蔡依林 - 布拉格广场', positionMatched: false }, track)).toBe(true);
  });

  it.each(['蔡依林,周杰伦 - 布拉格广场', 'Jolin Tsai，周杰倫 — Prague Square', '蔡依林、周杰伦 - 布拉格廣場'])(
    'requires a matching position for a lead followed by guests in %s',
    (title) => {
      const song = { title: track.title, names: track.names };
      expect(matchTrackName({ title, artists, positionMatched: true }, song)).toBe(true);
      expect(matchTrackName({ title, artists, positionMatched: false }, track)).toBe(false);
    },
  );

  it('can confirm the lead from the track alone', () => {
    expect(matchTrackName({ title: '蔡依林,周杰伦 - 布拉格广场', positionMatched: true }, track)).toBe(true);
  });

  it('rejects an album artist who conflicts with the track lead', () => {
    const input = { title: 'Jolin Tsai,周杰伦 - 布拉格广场', artists, positionMatched: true };
    expect(matchTrackName(input, track)).toBe(true);
    expect(matchTrackName(input, { ...track, artists: ['其他歌手', '蔡依林'] })).toBe(false);
  });

  it.each([
    '蔡依林,其他歌手 - 布拉格广场',
    '其他歌手 - 布拉格广场',
    '其他歌手,蔡依林 - 布拉格广场',
    '周杰伦,蔡依林 - 布拉格广场',
    '蔡依林, - 布拉格广场',
    '蔡依林,周杰伦 - 布拉格',
    '蔡依林,周杰伦 - 布拉格广场 (Live)',
    '布拉格广场 [Remix]',
    '布拉格广场 (伴奏)',
    'Prague Square (Karaoke Version)',
    '布拉格广场 (原唱版)',
  ])('rejects %s even at the right position', (title) => {
    expect(matchTrackName({ title, artists, positionMatched: true }, track)).toBe(false);
  });

  it.each(['蔡依林 feat. 周杰伦 - 布拉格广场', '布拉格广场（Feat. 周杰伦）', 'Prague Square ft. 周杰倫'])(
    'requires track evidence for the featured artist in %s',
    (title) => {
      expect(matchTrackName({ title, artists, positionMatched: false }, track)).toBe(true);
      expect(matchTrackName({ title, artists, positionMatched: true }, { ...track, artists: ['蔡依林'] })).toBe(false);
    },
  );

  it('accepts an explicit catalog guest as evidence for a credit in the filename', () => {
    const input = { title: 'Jolin Tsai feat.周杰伦 - 布拉格广场', artists, positionMatched: false };
    expect(matchTrackName(input, { title: '布拉格廣場 (featuring 周杰倫)' })).toBe(true);
    expect(matchTrackName(input, { title: '布拉格廣場 (feat. 其他歌手)' })).toBe(false);
  });

  it('keeps a remaster label independent of the guest', () => {
    const input = { title: '布拉格广场 (feat. 周杰伦) [2020 Remastered]', positionMatched: false };
    expect(matchTrackName(input, track)).toBe(true);
  });

  it('recognizes a guest in the catalog title and preserves the version', () => {
    const live = { ...track, title: '布拉格广场 (Live) [feat. 周杰伦]' };
    expect(matchTrackName({ title: '布拉格广场 (Live)', positionMatched: false }, live)).toBe(true);
    expect(matchTrackName({ title: '布拉格广场', positionMatched: true }, live)).toBe(false);
  });

  it('rejects contradictory guests and unknown leads', () => {
    const song = { title: 'Song (feat. B)', artists: ['A', 'B', 'C'] };
    for (const title of ['Song (feat. C)', 'A feat. C - Song', 'X feat. B - Song']) {
      expect(matchTrackName({ title, positionMatched: true }, song)).toBe(false);
    }
  });

  it('requires a nonempty name and evidence for each alias', () => {
    expect(matchTrackName({ title: '?!', positionMatched: true }, { title: '', names: ['...'] })).toBe(false);
    expect(matchTrackName({ title: 'Prague Square', positionMatched: true }, { title: track.title })).toBe(false);
    expect(matchTrackName({ title: 'Jolin Tsai - 布拉格广场', positionMatched: true }, track)).toBe(false);
  });
});
