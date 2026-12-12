import type { MediaFolders } from './album-parser';
import type { Guess } from './guess';
import { normalizeMatchName } from './match';
import { getExtension, getStem } from './parser';
import { fileNameOf, foldersBelow, readNamedTitle, splitDashed, stripLeadingDirectory } from './scan-path';

const AUDIOBOOK_EXTENSIONS = new Set(['m4b', 'm4a', 'mp3', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav']);
const BOOK_SHELF_FOLDER = /^(?:books?|ebooks?|audiobooks?|图书|电子书|有声书)$/iu;
const ISBN_TEXT = /(?:isbn[\s:_-]*)?(?<!\d)(?:97[89][\s-]?)?\d(?:[\s-]?\d){8}[\s-]?[\dX](?![\dX])/giu;
const ATTRIBUTED = /^(.+?)\s+by\s+((?:[A-Z][\p{L}.'-]*)(?:\s+[A-Z][\p{L}.'-]*)+|[\p{Script=Han}]{2,4})$/u;

function isChapter(stem: string): boolean {
  const name = stem.normalize('NFKC').replace(ISBN_TEXT, '').trim();
  return /^\d{1,3}(?:$|\s+[-–—]\s)/u.test(name)
    || /^0\d{1,3}(?:$|[\s._–—-])/u.test(name)
    || /^(?:chapter|ch|track|part|disc|disk|cd)[\s._-]*\d+(?:$|[\s._:–—-])/iu.test(name)
    || /^第[\d零〇一二三四五六七八九十百千两]+[章节回集]/u.test(name);
}

function bookPath(path: string, root: string, folders?: MediaFolders | null) {
  const stem = getStem(fileNameOf(path));
  if (!AUDIOBOOK_EXTENSIONS.has(getExtension(path))) return { name: stem, groupKey: null };

  const pathFolders = foldersBelow(path, root);
  const stripped = stripLeadingDirectory(pathFolders, [folders?.ebook, folders?.audiobook]);
  if (!stripped && pathFolders[0] && BOOK_SHELF_FOLDER.test(pathFolders[0])) pathFolders.shift();

  const parent = pathFolders.at(-1);
  if (!parent || !isChapter(stem)) return { name: stem, authorFolder: parent, groupKey: null };
  const normalized = path.replaceAll('\\', '/');
  return {
    name: parent,
    authorFolder: pathFolders.at(-2),
    groupKey: normalized.slice(0, normalized.lastIndexOf('/')),
  };
}

/** Return the slash-separated chapter directory, or null for a standalone file. */
export function audiobookGroupKey(path: string, root: string, folders?: MediaFolders | null): string | null {
  return bookPath(path, root, folders).groupKey;
}

/** Read a book from its file name, or from the containing folder for numbered chapters. */
export function readBookGuess(path: string, root: string, folders?: MediaFolders | null): Guess {
  const { name, authorFolder, groupKey } = bookPath(path, root, folders);
  const named = readNamedTitle(name.replace(ISBN_TEXT, ' '));
  const suffix = named.year == null ? splitYearSuffix(named.title) : null;
  const title = suffix?.title ?? named.title;
  const fields = { year: suffix?.year ?? named.year, season: null, episode: null };
  const attributed = splitAttributed(title);
  if (attributed) return { ...fields, title: attributed[0], creator: attributed[1], creatorExplicit: true };

  const outer = readNamedTitle(authorFolder ?? '').title || null;
  const authorKey = normalizeMatchName(outer ?? '');
  const pair = splitDashed(title);
  if (pair) {
    const [left, right] = pair;
    if (authorKey && normalizeMatchName(right) === authorKey) {
      return { ...fields, title: left, creator: right, creatorExplicit: true };
    }
    if (authorKey && normalizeMatchName(left) === authorKey) {
      return { ...fields, title: right, creator: left, creatorExplicit: true };
    }
    if (outer && !groupKey) return { ...fields, title, creator: outer, creatorExplicit: true };
    return { ...fields, title: left, creator: right };
  }

  const numericPair = suffix && splitDashed(named.title);
  if (numericPair && authorKey && normalizeMatchName(title) === authorKey) {
    return { ...fields, title: numericPair[1], creator: title, creatorExplicit: true, year: null };
  }
  return {
    ...fields,
    title,
    creator: outer,
    ...(outer ? { creatorExplicit: true } : {}),
    ...(numericPair && !outer ? { yearMayBeTitle: true } : {}),
  };
}

function splitYearSuffix(name: string): { title: string; year: number } | null {
  const match = name.match(/^(.+)\s+[-–—.]\s*([\d０-９]{4})$/u);
  if (!match) return null;
  const year = Number(match[2]!.normalize('NFKC'));
  return year >= 1000 && year <= 2099 ? { title: match[1]!, year } : null;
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
