import { describe, expect, it } from 'vitest';
import { readAlbumGuess, type MediaFolders } from '../src/index';

describe('readAlbumGuess [spec: matching-3]', () => {
  it('reads the album from its folder and the artist from the folder above it', () => {
    expect(readAlbumGuess('Music/Radiohead/OK Computer (1997) [FLAC 24-96]/01 Airbag.flac', 'Music')).toEqual({
      title: 'OK Computer',
      creator: 'Radiohead',
      year: 1997,
      season: null,
      episode: null,
    });
    expect(readAlbumGuess('Music/Radiohead/OK Computer/CD2/01 Lucky.flac', 'Music')).toMatchObject({
      title: 'OK Computer',
      creator: 'Radiohead',
    });
    expect(readAlbumGuess('Music/Radiohead/1997 - OK Computer/01.flac', 'Music')).toMatchObject({
      title: 'OK Computer',
      year: 1997,
    });
  });

  it('splits "Artist - Album" and does not take the scanned folder as an artist', () => {
    expect(readAlbumGuess('Music/Radiohead - OK Computer (1997)/01 Airbag.flac', 'Music')).toMatchObject({
      title: 'OK Computer',
      creator: 'Radiohead',
      year: 1997,
    });
    expect(readAlbumGuess('Music/OK Computer/01 Airbag.flac', 'Music')).toMatchObject({
      title: 'OK Computer',
      creator: null,
    });
    expect(readAlbumGuess('Radiohead/Kid A - Deluxe/01.flac', '')).toMatchObject({
      title: 'Kid A - Deluxe',
      creator: 'Radiohead',
    });
    expect(readAlbumGuess('Music/loose.mp3', 'Music').title).toBe('');
  });

  it('strips a leading music shelf folder when scanning from a storage root', () => {
    expect(readAlbumGuess('Airtrove/Music/Radiohead/OK Computer (1997)/01 Airbag.flac', 'Airtrove')).toMatchObject({
      title: 'OK Computer',
      creator: 'Radiohead',
      year: 1997,
    });
    expect(readAlbumGuess('Airtrove/Music/Radiohead - OK Computer (1997)/01 Airbag.flac', 'Airtrove')).toMatchObject({
      title: 'OK Computer',
      creator: 'Radiohead',
      year: 1997,
    });
    expect(readAlbumGuess('Airtrove/Music/OK Computer/01 Airbag.flac', 'Airtrove')).toMatchObject({
      title: 'OK Computer',
      creator: null,
    });
    expect(readAlbumGuess('Airtrove/Music/loose.mp3', 'Airtrove').title).toBe('');
  });

  it('strips the configured music shelf and accepts spelling differences in the repeated artist', () => {
    const folders: MediaFolders = { music: 'archive/records' };
    expect(readAlbumGuess('Library/Archive/Records/Album/01.flac', 'Library', folders)).toMatchObject({
      title: 'Album',
      creator: null,
    });
    expect(readAlbumGuess('Library/Archive/Records/ＡＣ／ＤＣ/AC-DC - Album (1980)/Disc 2/01.flac', 'Library', folders))
      .toMatchObject({ title: 'Album', creator: 'AC-DC', year: 1980 });
  });

  it.each([
    ['Taylor Swift/1989', '1989', null],
    ['Taylor Swift/1989 (2014)', '1989', 2014],
    ['Taylor Swift/2014 - 1989', '1989', 2014],
    ['Taylor Swift - 1989', '1989', null],
    ['Taylor Swift - 1989 - 2014', '1989', 2014],
    ['Taylor Swift/Taylor Swift - 1989 (2014)', '1989', 2014],
    ['Taylor Swift/1989 [Deluxe] [FLAC]', '1989 [Deluxe]', null],
  ])('keeps a numeric album title in %s', (folder, title, year) => {
    expect(readAlbumGuess(`Music/${folder}/01.flac`, 'Music')).toMatchObject({ title, creator: 'Taylor Swift', year });
  });

  it('compares a repeated artist by the same rules as a credit and keeps edition words', () => {
    expect(readAlbumGuess('Music/任贤齐/任賢齊 - 心太軟 (Deluxe)/01.flac', 'Music')).toMatchObject({
      creator: '任賢齊', title: '心太軟 (Deluxe)',
    });
    expect(readAlbumGuess('Music/Queen/Queen (Live) - Hits/01.flac', 'Music')).toMatchObject({
      creator: 'Queen', title: 'Queen (Live) - Hits',
    });
  });
});
