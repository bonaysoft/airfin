import type { Guess } from './guess';
import { foldersBelow, readNamedTitle, splitDashed, stripLeadingDirectory } from './scan-path';

/** Shelf paths relative to the scan root. */
export interface MediaFolders {
  music?: string | null;
  ebook?: string | null;
  audiobook?: string | null;
}

const DISC_FOLDER = /^(?:cd|disc|disk)[\s._-]*\d{1,2}$/iu;
const MUSIC_SHELF_FOLDER = /^(?:music|audio|音乐)$/iu;

/** Read the album's title, artist and year from its folders. */
export function readAlbumGuess(path: string, root: string, folders?: MediaFolders | null): Guess {
  const pathFolders = foldersBelow(path, root);
  const stripped = stripLeadingDirectory(pathFolders, [folders?.music]);
  if (!stripped && pathFolders[0] && MUSIC_SHELF_FOLDER.test(pathFolders[0])) pathFolders.shift();
  if (pathFolders.length > 0 && DISC_FOLDER.test(pathFolders.at(-1) ?? '')) pathFolders.pop();
  const album = pathFolders.at(-1);
  const artistFolder = pathFolders.at(-2) ?? null;
  const none = { creator: null, year: null, season: null, episode: null };
  if (!album) return { ...none, title: '' };
  const named = readNamedTitle(album);
  const dashed = splitDashed(named.title);
  const artist = artistFolder ? readNamedTitle(artistFolder).title : null;
  const split = dashed && (!artist || sameName(dashed[0], artist));
  return {
    ...none,
    title: split ? dashed[1] : named.title,
    creator: split ? dashed[0] : artist || null,
    year: named.year,
  };
}

function sameName(a: string, b: string): boolean {
  return normalize(a) === normalize(b);
}

function normalize(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[\p{P}\p{S}\s]+/gu, '');
}
