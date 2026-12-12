import { describe, expect, it } from 'vitest';
import { audiobookGroupKey, readBookGuess, readIsbn, type MediaFolders } from '../src/index';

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

  it.each([
    ['劉慈欣/刘慈欣 - 三体', '三体', '刘慈欣'],
    ['刘慈欣/三体 - 劉慈欣', '三体', '劉慈欣'],
    ['Dune/Dune by Frank Herbert', 'Dune', 'Frank Herbert'],
    ['George Orwell/George Orwell - 1984', '1984', 'George Orwell'],
  ])('resolves explicit authorship in %s', (path, title, creator) => {
    expect(readBookGuess(`Audiobooks/${path}/01.mp3`, '')).toMatchObject({
      title, creator, creatorExplicit: true, year: null,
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

  it.each([
    ['Beowulf - １０００', 'Beowulf', null, 1000],
    ['Beowulf - 0999', 'Beowulf', '0999', null],
    ['Future - 2099', 'Future', null, 2099],
    ['Future - 2100', 'Future', '2100', null],
    ['1984 - George Orwell (1949)', '1984', 'George Orwell', 1949],
    ['1984 - George Orwell', '1984', 'George Orwell', null],
    ['George Orwell - 1984 (1949)', 'George Orwell', '1984', 1949],
    ['1984 - George Orwell - 1949', '1984', 'George Orwell', 1949],
    ['George Orwell - 1984 - 1949', 'George Orwell', '1984', 1949],
    ['Dune - Frank Herbert - 1965', 'Dune', 'Frank Herbert', 1965],
    ['Frank Herbert - Dune - 1965', 'Frank Herbert', 'Dune', 1965],
    ['Dune - 1965', 'Dune', null, 1965],
    ['Dune [Illustrated] . 1965', 'Dune [Illustrated]', null, 1965],
    ['Dune by Frank Herbert - 1965', 'Dune', 'Frank Herbert', 1965],
    ['三体 - 刘慈欣（２００８）', '三体', '刘慈欣', 2008],
    ['三体 - 刘慈欣 - ２００８', '三体', '刘慈欣', 2008],
    ['三体（2008） - 刘慈欣', '三体', '刘慈欣', 2008],
    ['The Three-Body Problem', 'The Three-Body Problem', null, null],
    ['Dune - Part One by Frank Herbert', 'Dune - Part One', 'Frank Herbert', null],
  ])('separates title, attribution and year in %s', (name, title, creator, year) => {
    expect(readBookGuess(`Books/${name}.epub`, 'Books')).toMatchObject({ title, creator, year });
  });

  it('keeps a two-part early year available as a possible title', () => {
    expect(readBookGuess('Author - 1813.epub', '')).toMatchObject({
      title: 'Author', creator: null, year: 1813, yearMayBeTitle: true,
    });
  });

  it.each([
    ['George Orwell', '1984.m4b', '1984', null],
    ['George Orwell', 'Animal Farm.m4b', 'Animal Farm', null],
    ['George Orwell', 'George Orwell - 1984.mp3', '1984', null],
    ['Frank Herbert', 'Dune.m4b', 'Dune', null],
    ['Frank Herbert', 'Dune Messiah.m4b', 'Dune Messiah', null],
    ['Frank Herbert', '978-0-441-01359-3 Dune (1965).mp3', 'Dune', 1965],
    ['Frank Herbert', 'Chapterhouse Dune.flac', 'Chapterhouse Dune', null],
    ['Frank Herbert', 'Dune Part 2.mp3', 'Dune Part 2', null],
    ['刘慈欣', '三体 第一章.m4b', '三体 第一章', null],
    ['Solomon Northup', '12 Years a Slave.mp3', '12 Years a Slave', null],
    ['Arthur C. Clarke', '2001 - A Space Odyssey.m4b', '2001 - A Space Odyssey', null],
  ])('keeps %s/%s separate from other books by the same author', (creator, file, title, year) => {
    const path = `vault/Spoken/${creator}/${file}`;
    const folders = { audiobook: 'Spoken' };
    expect(readBookGuess(path, 'vault', folders)).toEqual({
      title, creator, creatorExplicit: true, year, season: null, episode: null,
    });
    expect(audiobookGroupKey(path, 'vault', folders)).toBeNull();
  });

  it.each([
    '01.mp3', '02.m4b', '003 - Arrakis.mp3', '04 Introduction.flac', 'Chapter 5 Arrakis.m4b',
    '12.mp3', '0001.mp3', '13  — Arrakis.mp3', '9780441013593 Chapter 1.mp3', '第１２章.mp3',
    'Ch. 06.mp3', 'Track_07.ogg', 'Part-8.aac', 'Disc 01 of 11.mp3', '第十章 沙丘.mp3',
  ])('groups %s with the book named by its folder', (file) => {
    const directory = 'Audiobooks/Frank Herbert/Dune';
    const path = `${directory}/${file}`;
    expect(audiobookGroupKey(path, '')).toBe(directory);
    expect(readBookGuess(path, '')).toMatchObject({
      title: 'Dune', creator: 'Frank Herbert', creatorExplicit: true, year: null,
    });
  });

  it('groups chapters only below the shelf used to read the book', () => {
    const folders = { ebook: 'Archive', audiobook: 'Archive/Audio' };
    const shelf = '/Library/archive/audio';
    expect(audiobookGroupKey(`${shelf}/Dune.m4b`, '/Library', folders)).toBeNull();
    expect(readBookGuess(`${shelf}/Dune.m4b`, '/Library', folders).title).toBe('Dune');
    expect(audiobookGroupKey('Audiobooks/Dune.m4b', '')).toBeNull();
    expect(audiobookGroupKey('Shelf/Dune.mp3', 'Shelf')).toBeNull();
    expect(audiobookGroupKey('Books/Frank Herbert/Dune.epub', 'Books')).toBeNull();
    expect(audiobookGroupKey('Books/Frank Herbert/01.epub', 'Books')).toBeNull();
    for (const chapter of ['01.mp3', '02.m4b']) {
      const path = `${shelf}/Frank Herbert/Dune/${chapter}`;
      expect(audiobookGroupKey(path, '/Library', folders)).toBe(`${shelf}/Frank Herbert/Dune`);
      expect(readBookGuess(path, '/Library', folders)).toMatchObject({ title: 'Dune', creator: 'Frank Herbert' });
    }
    expect(audiobookGroupKey('Library\\有声书\\沙丘\\01.mp3', 'Library')).toBe('Library/有声书/沙丘');
  });
});
