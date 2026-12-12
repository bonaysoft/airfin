import { normalizeMatchName } from './match';
import { splitDashed } from './scan-path';

function trackText(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .replace(/\s*[([](?:\d{4}\s+)?remaster(?:ed)?[)\]]$/iu, '')
    .replaceAll('&', 'and');
}

function trackName(value: string): string {
  return normalizeMatchName(trackText(value));
}

export function splitFeature(value: string): { name: string; guest?: string } {
  const match = value.match(/^(.+?)(?:\s*[(\[]|\s+)(?:feat(?:uring)?|ft)(?:\.\s*|\s+)(.+?)[)\]]?$/iu);
  return match ? { name: match[1]!, guest: trackName(match[2]!) } : { name: value };
}

function matchesArtist(
  prefix: string,
  album: string[],
  credits: string[],
  positionMatched: boolean,
): boolean {
  const [lead, ...others] = prefix.split(/[,、]/u).map(trackName);
  if (!lead) return false;
  if (!others.length) return album.includes(lead) || credits.includes(lead);
  if (!positionMatched || others.includes('')) return false;

  if (credits.length > 1 && others.some((guest) => !credits.slice(1).includes(guest))) return false;
  const primary = credits[0];
  return primary === lead || (album.includes(lead) && (!primary || album.includes(primary)));
}

/**
 * Compare a filename without its track number to one catalog track.
 * Pass trusted album artist names and aliases in input.artists and the track's
 * credits in billing order in track.artists. Only a lineup needs a matching position.
 */
export function matchTrackName(
  input: { title: string; artists?: readonly string[]; positionMatched: boolean },
  track: { title: string; names?: readonly string[]; artists?: readonly string[] },
): boolean {
  const title = trackText(input.title);
  const full = normalizeMatchName(title);
  if (!full) return false;
  const names = [track.title, ...(track.names ?? [])].map(trackText);
  if (names.some((name) => normalizeMatchName(name) === full)) return true;

  const credits = (track.artists ?? []).map(trackName);
  const pair = splitDashed(title);
  const prefix = pair && splitFeature(pair[0]);
  if (prefix && !matchesArtist(prefix.name, (input.artists ?? []).map(trackName), credits, input.positionMatched)) {
    return false;
  }

  const file = splitFeature(pair ? pair[1] : title);
  const key = trackName(file.name);
  if (!key || (prefix?.guest != null && file.guest != null && prefix.guest !== file.guest)) return false;
  const guest = prefix?.guest ?? file.guest;
  return names.some((name) => {
    const catalog = splitFeature(name);
    if (trackName(catalog.name) !== key) return false;
    if (guest != null && catalog.guest != null) return !!guest && guest === catalog.guest;
    const featured = guest ?? catalog.guest;
    return featured == null || (!!featured && credits.includes(featured));
  });
}
