const BRACKETED = /\([^)]*\)|（[^）]*）|\[[^\]]*\]|\{[^}]*\}|【[^】]*】/gu;
const RELEASE_NOTE =
  /\b(?:flac|mp3|aac|alac|ape|wav|dsd|dsf|m4a|ogg|opus|web|cd|sacd|vinyl|lp|hi-?res|lossless|\d{2,3}\s*kbps|\d{2}\s*-?\s*bits?|\d{2,3}(?:\.\d)?\s*khz|v0|v2|320|z-lib(?:\.org)?|epub|pdf|mobi|azw3)\b/iu;

export function foldersBelow(path: string, root: string): string[] {
  const folders = segments(path).slice(0, -1);
  const top = segments(root);
  const inside = top.every((part, index) => folders[index] === part);
  return inside ? folders.slice(top.length) : folders;
}

export function stripLeadingDirectory(
  folders: string[],
  candidates: ReadonlyArray<string | null | undefined>,
): boolean {
  const ordered = candidates
    .map((candidate) => (candidate ? segments(candidate) : []))
    .filter((parts) => parts.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const target of ordered) {
    if (
      folders.length >= target.length &&
      target.every((part, i) => folders[i]?.toLowerCase() === part.toLowerCase())
    ) {
      folders.splice(0, target.length);
      return true;
    }
  }
  return false;
}

export function fileNameOf(path: string): string {
  return segments(path).at(-1) ?? path;
}

export function readNamedTitle(name: string): { title: string; year: number | null } {
  let year: number | null = null;
  const title = name
    .replace(BRACKETED, (whole) => {
      const text = whole.slice(1, -1).trim();
      const digits = text.normalize('NFKC');
      if (/^(?:1\d|20)\d{2}$/u.test(digits)) {
        year ??= Number(digits);
        return ' ';
      }
      return !text || RELEASE_NOTE.test(text) ? ' ' : whole;
    })
    .replace(/_/gu, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/gu, '');
  return { title, year };
}

export function splitDashed(name: string): [string, string] | null {
  const match = name.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
  return match ? [match[1]!.trim(), match[2]!.trim()] : null;
}

function segments(path: string): string[] {
  return path.replaceAll('\\', '/').split('/').filter(Boolean);
}
