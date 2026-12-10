import { describe, expect, it } from 'vitest';
import { readBookGuess, readIsbn, type MediaFolders } from '../src/index';

describe('scanned books [spec: matching-3]', () => {
  it('reads an ebook from its file name and an audiobook from its folder', () => {
    expect(readBookGuess('Books/The Three-Body Problem - Liu Cixin (2008).epub', 'Books')).toEqual({
      title: 'The Three-Body Problem',
      creator: 'Liu Cixin',
      year: 2008,
      season: null,
      episode: null,
    });
    expect(readBookGuess('Books/Dune [z-lib.org].pdf', 'Books')).toMatchObject({ title: 'Dune', creator: null });
    expect(readBookGuess('Books/Nineteen Eighty-Four by George Orwell.epub', 'Books')).toMatchObject({
      title: 'Nineteen Eighty-Four',
      creator: 'George Orwell',
    });
    expect(
      readBookGuess('Audiobooks/Jane Austen/Pride and Prejudice (1853)/Disc 01 of 11.mp3', 'Audiobooks'),
    ).toMatchObject({
      title: 'Pride and Prejudice',
      creator: 'Jane Austen',
    });
    expect(readBookGuess('Books/9780441013593 Dune.epub', 'Books')).toMatchObject({ title: 'Dune' });
    expect(readBookGuess('Audiobooks/Frank Herbert/Dune/03 - Chapter 3.mp3', 'Audiobooks')).toMatchObject({
      title: 'Dune',
      creator: 'Frank Herbert',
    });
    expect(readBookGuess('Audiobooks/Dune - Frank Herbert/03.m4b', 'Audiobooks')).toMatchObject({
      title: 'Dune',
      creator: 'Frank Herbert',
    });
    expect(readBookGuess('Airtrove/Audiobooks/Frank Herbert/Dune/03 - Chapter 3.mp3', 'Airtrove')).toMatchObject({
      title: 'Dune',
      creator: 'Frank Herbert',
    });
    expect(readBookGuess('Airtrove/Audiobooks/Dune/03.m4b', 'Airtrove')).toMatchObject({
      title: 'Dune',
      creator: null,
    });
    expect(readBookGuess('Airtrove/Books/Dune - Frank Herbert.m4b', 'Airtrove')).toMatchObject({
      title: 'Dune',
      creator: 'Frank Herbert',
    });
  });

  it('strips the longest configured book shelf first', () => {
    const folders: MediaFolders = { ebook: 'archive', audiobook: 'archive/recordings' };
    expect(readBookGuess('Library/Archive/Recordings/Dune/01.m4b', 'Library', folders)).toEqual({
      title: 'Dune',
      creator: null,
      year: null,
      season: null,
      episode: null,
    });
  });

  it('finds a valid ISBN-13, or an ISBN-10 turned into one, and nothing else', () => {
    expect(readIsbn('Books/Dune 978-0-441-01359-3.epub')).toBe('9780441013593');
    expect(readIsbn('Books/Dune ISBN 0441013597.epub')).toBe('9780441013593');
    expect(readIsbn('Books/Dune 9780441013590.epub')).toBeNull();
    expect(readIsbn('Books/Dune 2008.epub')).toBeNull();
  });
});
