import type { MediaFolders } from './album-parser';
import type { Guess } from './guess';
import { normalizeMatchName } from './match';
import { getExtension, getStem } from './parser';
import { fileNameOf, foldersBelow, readNamedTitle, splitDashed, stripLeadingDirectory } from './scan-path';

const AUDIOBOOK_EXTENSIONS = new Set(['m4b', 'm4a', 'mp3', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav']);
const BOOK_SHELF_FOLDER = /^(?:books?|ebooks?|audiobooks?|图书|电子书|有声书)$/iu;
const ISBN_TEXT = /(?:isbn[\s:_-]*)?(?<!\d)(?:97[89][\s-]?)?\d(?:[\s-]?\d){8}[\s-]?[\dX](?![\dX])/giu;
const ATTRIBUTED = /^(.+?)\s+by\s+((?:[A-Z][\p{L}.'-]*)(?:\s+[A-Z][\p{L}.'-]*)+|[\p{Script=Han}]{2,4})$/u;

function audiobookFolders(path: string, root: string, folders?: MediaFolders | null): string[] {
  if (!AUDIOBOOK_EXTENSIONS.has(getExtension(path))) return [];
  const pathFolders = foldersBelow(path, root);
  const stripped = stripLeadingDirectory(pathFolders, [folders?.ebook, folders?.audiobook]);
  if (!stripped && pathFolders[0] && BOOK_SHELF_FOLDER.test(pathFolders[0])) pathFolders.shift();
  return pathFolders;
}

/** Return the slash-separated chapter directory, or null for a standalone file. */
export function audiobookGroupKey(path: string, root: string, folders?: MediaFolders | null): string | null {
  if (!audiobookFolders(path, root, folders).length) return null;
  const normalized = path.replaceAll('\\', '/');
  return normalized.slice(0, normalized.lastIndexOf('/'));
}

/** Read an ebook's guess from its file name or an audiobook's guess from its folders. */
export function readBookGuess(path: string, root: string, folders?: MediaFolders | null): Guess {
  const pathFolders = audiobookFolders(path, root, folders);
  const name = pathFolders.at(-1) ?? getStem(fileNameOf(path));
  const named = readNamedTitle(name.replace(ISBN_TEXT, ' '));
  const suffix = named.year == null ? splitYearSuffix(named.title) : null;
  const title = suffix?.title ?? named.title;
  const fields = { year: suffix?.year ?? named.year, season: null, episode: null };
  const attributed = splitAttributed(title);
  if (attributed) return { ...fields, title: attributed[0], creator: attributed[1], creatorExplicit: true };

  const outer = readNamedTitle(pathFolders.at(-2) ?? '').title || null;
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
