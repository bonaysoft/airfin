import type { MediaFolders } from './album-parser';
import type { Guess } from './guess';
import { getExtension, getStem } from './parser';
import { fileNameOf, foldersBelow, readNamedTitle, splitDashed, stripLeadingDirectory } from './scan-path';

const EBOOK_EXTENSIONS = new Set(['epub', 'pdf', 'mobi', 'azw3', 'azw', 'fb2', 'fbz', 'djvu', 'cbz']);
const AUDIOBOOK_EXTENSIONS = new Set(['m4b', 'm4a', 'mp3', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav']);
const BOOK_SHELF_FOLDER = /^(?:books?|ebooks?|audiobooks?|图书|电子书|有声书)$/iu;
const ISBN_TEXT = /(?:isbn[\s:_-]*)?(?<!\d)(?:97[89][\s-]?)?\d(?:[\s-]?\d){8}[\s-]?[\dX](?![\dX])/giu;
const ATTRIBUTED = /^(.+?)\s+by\s+((?:[A-Z][\p{L}.'-]*)(?:\s+[A-Z][\p{L}.'-]*)+|[\p{Script=Han}]{2,4})$/u;

/** Read an ebook's guess from its file name or an audiobook's guess from its folders. */
export function readBookGuess(path: string, root: string, folders?: MediaFolders | null): Guess {
  const pathFolders = foldersBelow(path, root);
  const stripped = stripLeadingDirectory(pathFolders, [folders?.ebook, folders?.audiobook]);
  if (!stripped && pathFolders[0] && BOOK_SHELF_FOLDER.test(pathFolders[0])) pathFolders.shift();
  const fileName = fileNameOf(path);
  const audiobook = scannedBookFormat(fileName) === 'audiobook';
  const name = audiobook ? pathFolders.at(-1) || getStem(fileName) : getStem(fileName);
  const named = readNamedTitle(name.replace(ISBN_TEXT, ' '));
  const dashed = splitDashed(named.title) ?? splitAttributed(named.title);
  const outer = audiobook ? pathFolders.at(-2) : undefined;
  return {
    title: dashed ? dashed[0] : named.title,
    creator: dashed ? dashed[1] : outer ? readNamedTitle(outer).title || null : null,
    year: named.year,
    season: null,
    episode: null,
  };
}

function scannedBookFormat(fileName: string): 'ebook' | 'audiobook' | null {
  const extension = getExtension(fileName);
  if (EBOOK_EXTENSIONS.has(extension)) return 'ebook';
  return AUDIOBOOK_EXTENSIONS.has(extension) ? 'audiobook' : null;
}

function splitAttributed(name: string): [string, string] | null {
  const match = name.match(ATTRIBUTED);
  return match ? [match[1]!, match[2]!] : null;
}

/** Return the first valid ISBN in the path as an ISBN-13. */
export function readIsbn(path: string): string | null {
  for (const found of path.matchAll(ISBN_TEXT)) {
    const digits = found[0]
      .replace(/^isbn[\s:_-]*/iu, '')
      .replace(/[\s-]/gu, '')
      .toUpperCase();
    if (digits.length === 13 && /^97[89]\d{10}$/u.test(digits) && isbn13Valid(digits)) return digits;
    if (digits.length === 10 && /^\d{9}[\dX]$/u.test(digits) && isbn10Valid(digits)) {
      const body = `978${digits.slice(0, 9)}`;
      return body + isbn13Check(body);
    }
  }
  return null;
}

function isbn13Check(body: string): string {
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}

function isbn13Valid(digits: string): boolean {
  return isbn13Check(digits.slice(0, 12)) === digits[12];
}

function isbn10Valid(digits: string): boolean {
  const sum = [...digits].reduce(
    (total, digit, index) => total + (digit === 'X' ? 10 : Number(digit)) * (10 - index),
    0,
  );
  return sum % 11 === 0;
}
