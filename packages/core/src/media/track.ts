import { normalizeMatchName } from './match';
import { splitDashed } from './scan-path';

const REMASTER = String.raw`(?:\d{4}\s+remaster(?:ed)?|remaster(?:ed)?(?:\s+\d{4})?)`;
const REMASTER_SUFFIX = new RegExp(
  String.raw`(?:\s*\(${REMASTER}\)|\s*\[${REMASTER}\]|\s+[-–—]\s+${REMASTER})$`,
  'iu',
);
const FEATURE = String.raw`(?:feat(?:uring)?|ft)(?:\.\s*|\s+)`;
const FEATURE_SUFFIX = new RegExp(
  String.raw`^(.+?)(?:\s*\(${FEATURE}(.+)\)|\s*\[${FEATURE}(.+)\]|\s+${FEATURE}(.+))$`,
  'iu',
);

function trackText(value: string): string {
  return value.normalize('NFKC').trim().replace(REMASTER_SUFFIX, '');
}

function trackKey(value: string): string {
  return normalizeMatchName(value.replaceAll('&', 'and'));
}

function trackName(value: string): string {
  return trackKey(trackText(value));
}

function readFeature(value: string): { name: string; guest?: string } {
  const match = value.match(FEATURE_SUFFIX);
  return match ? { name: match[1]!, guest: match[2] ?? match[3] ?? match[4] } : { name: value };
}

export function splitFeature(value: string): { name: string; guest?: string } {
  const { name, guest } = readFeature(value);
  return guest == null ? { name } : { name, guest: trackName(guest) };
}

function confirmsGuest(credits: string[], guest: string): boolean {
  return (
    credits.includes(trackName(guest)) ||
    guest.split(/\s*&\s*|\s+and\s+|,\s*/iu).every((artist) => credits.includes(trackName(artist)))
  );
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
 * credits in billing order in track.artists. When catalog credits are absent,
 * a featured credit suffix in the filename needs a matching position.
 */
export function matchTrackName(
  input: { title: string; artists?: readonly string[]; positionMatched: boolean },
  track: { title: string; names?: readonly string[]; artists?: readonly string[] },
): boolean {
  const title = trackText(input.title);
  const full = trackKey(title);
  if (!full) return false;
  const names = [track.title, ...(track.names ?? [])].map(trackText);
  if (names.some((name) => trackKey(name) === full)) return true;

  const credits = (track.artists ?? []).map(trackName).filter(Boolean);
  const catalog = names.map(readFeature);
  const matchesTitle = (value: string, prefixGuest?: string): boolean => {
    const file = readFeature(value);
    const key = trackName(file.name);
    if (!key) return false;
    if (prefixGuest != null && file.guest != null && trackName(prefixGuest) !== trackName(file.guest)) return false;

    const guest = prefixGuest ?? file.guest;
    return catalog.some((name) => {
      if (trackName(name.name) !== key) return false;
      if (guest != null && name.guest != null) {
        const guestKey = trackName(guest);
        return !!guestKey && guestKey === trackName(name.guest);
      }
      const featured = guest ?? name.guest;
      if (featured == null) return true;
      if (!trackName(featured)) return false;
      if (confirmsGuest(credits, featured)) return true;
      return file.guest != null && prefixGuest == null && !credits.length && input.positionMatched;
    });
  };

  const pair = splitDashed(title);
  if (!pair) return matchesTitle(title);

  const prefix = readFeature(pair[0]);
  // A guest before the dash belongs to the artist prefix.
  if (prefix.guest == null && matchesTitle(title)) return true;
  return (
    matchesArtist(prefix.name, (input.artists ?? []).map(trackName), credits, input.positionMatched) &&
    matchesTitle(pair[1], prefix.guest)
  );
}
