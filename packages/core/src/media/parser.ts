const VIDEO_EXTENSIONS = new Set([
  'mkv',
  'mp4',
  'avi',
  'mov',
  'm4v',
  'ts',
  'webm',
  'wmv',
  'flv',
  'm2ts',
]);

const SUBTITLE_EXTENSIONS = new Set(['srt', 'ass', 'ssa', 'vtt', 'sub']);

const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'flac',
  'm4a',
  'aac',
  'ogg',
  'opus',
  'wav',
  'wma',
  'ape',
  'aiff',
]);

export type FileKind = 'video' | 'audio' | 'subtitle' | 'other';

export interface ParsedTrack {
  artist: string;
  album: string;
  year?: number;
  title: string;
  trackNumber?: number;
  discNumber?: number;
  container: string;
}

export interface ParsedMovie {
  mediaType: 'movie';
  title: string;
  year?: number;
  tmdbId?: number;
  container: string;
}

export interface ParsedEpisode {
  mediaType: 'episode';
  seriesTitle: string;
  seriesYear?: number;
  tmdbId?: number;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle?: string;
  container: string;
}

export type ParsedVideo = ParsedMovie | ParsedEpisode;

export interface ParsedSubtitle {
  directory: string;
  fileName: string;
  stem: string;
  codec: string;
  language: string;
  displayTitle: string;
  isDefault: boolean;
  isForced: boolean;
}

interface SubtitleLanguage {
  code: string;
  label: string;
}

const LANGUAGE_LABELS: Record<string, SubtitleLanguage> = {
  zh: { code: 'chi', label: '中文' },
  chi: { code: 'chi', label: '中文' },
  zho: { code: 'chi', label: '中文' },
  chinese: { code: 'chi', label: '中文' },
  cn: { code: 'chi', label: '中文' },
  中文: { code: 'chi', label: '中文' },
  中字: { code: 'chi', label: '中文' },
  'zh-cn': { code: 'chi', label: '简体中文' },
  'zh-hans': { code: 'chi', label: '简体中文' },
  chs: { code: 'chi', label: '简体中文' },
  sc: { code: 'chi', label: '简体中文' },
  simplified: { code: 'chi', label: '简体中文' },
  简体: { code: 'chi', label: '简体中文' },
  简中: { code: 'chi', label: '简体中文' },
  'zh-tw': { code: 'chi', label: '繁體中文' },
  'zh-hk': { code: 'chi', label: '繁體中文' },
  'zh-hant': { code: 'chi', label: '繁體中文' },
  cht: { code: 'chi', label: '繁體中文' },
  tc: { code: 'chi', label: '繁體中文' },
  traditional: { code: 'chi', label: '繁體中文' },
  繁体: { code: 'chi', label: '繁體中文' },
  繁中: { code: 'chi', label: '繁體中文' },
  en: { code: 'eng', label: 'English' },
  eng: { code: 'eng', label: 'English' },
  english: { code: 'eng', label: 'English' },
  'en-us': { code: 'eng', label: 'English' },
  'en-gb': { code: 'eng', label: 'English' },
  英文: { code: 'eng', label: 'English' },
  ja: { code: 'jpn', label: '日本語' },
  jp: { code: 'jpn', label: '日本語' },
  jpn: { code: 'jpn', label: '日本語' },
  japanese: { code: 'jpn', label: '日本語' },
  ko: { code: 'kor', label: '한국어' },
  kor: { code: 'kor', label: '한국어' },
  korean: { code: 'kor', label: '한국어' },
  fr: { code: 'fre', label: 'Français' },
  fre: { code: 'fre', label: 'Français' },
  fra: { code: 'fre', label: 'Français' },
  french: { code: 'fre', label: 'Français' },
  de: { code: 'ger', label: 'Deutsch' },
  ger: { code: 'ger', label: 'Deutsch' },
  deu: { code: 'ger', label: 'Deutsch' },
  german: { code: 'ger', label: 'Deutsch' },
  es: { code: 'spa', label: 'Español' },
  spa: { code: 'spa', label: 'Español' },
  spanish: { code: 'spa', label: 'Español' },
  afr: { code: 'afr', label: 'Afrikaans' },
  alb: { code: 'alb', label: 'Albanian' },
  sqi: { code: 'alb', label: 'Albanian' },
  amh: { code: 'amh', label: 'Amharic' },
  ara: { code: 'ara', label: 'العربية' },
  arabic: { code: 'ara', label: 'العربية' },
  arm: { code: 'arm', label: 'Armenian' },
  hye: { code: 'arm', label: 'Armenian' },
  asm: { code: 'asm', label: 'Assamese' },
  aze: { code: 'aze', label: 'Azerbaijani' },
  baq: { code: 'baq', label: 'Basque' },
  eus: { code: 'baq', label: 'Basque' },
  bel: { code: 'bel', label: 'Belarusian' },
  ben: { code: 'ben', label: 'Bengali' },
  bos: { code: 'bos', label: 'Bosnian' },
  bul: { code: 'bul', label: 'Bulgarian' },
  bur: { code: 'bur', label: 'Burmese' },
  mya: { code: 'bur', label: 'Burmese' },
  cat: { code: 'cat', label: 'Català' },
  ceb: { code: 'ceb', label: 'Cebuano' },
  cze: { code: 'cze', label: 'Čeština' },
  ces: { code: 'cze', label: 'Čeština' },
  cym: { code: 'wel', label: 'Welsh' },
  wel: { code: 'wel', label: 'Welsh' },
  dan: { code: 'dan', label: 'Dansk' },
  danish: { code: 'dan', label: 'Dansk' },
  dut: { code: 'dut', label: 'Nederlands' },
  nld: { code: 'dut', label: 'Nederlands' },
  dutch: { code: 'dut', label: 'Nederlands' },
  epo: { code: 'epo', label: 'Esperanto' },
  est: { code: 'est', label: 'Estonian' },
  fao: { code: 'fao', label: 'Faroese' },
  fil: { code: 'fil', label: 'Filipino' },
  tgl: { code: 'tgl', label: 'Tagalog' },
  fin: { code: 'fin', label: 'Suomi' },
  finnish: { code: 'fin', label: 'Suomi' },
  geo: { code: 'geo', label: 'Georgian' },
  kat: { code: 'geo', label: 'Georgian' },
  glg: { code: 'glg', label: 'Galego' },
  gle: { code: 'gle', label: 'Irish' },
  gre: { code: 'gre', label: 'Ελληνικά' },
  ell: { code: 'gre', label: 'Ελληνικά' },
  greek: { code: 'gre', label: 'Ελληνικά' },
  guj: { code: 'guj', label: 'Gujarati' },
  heb: { code: 'heb', label: 'עברית' },
  hebrew: { code: 'heb', label: 'עברית' },
  hin: { code: 'hin', label: 'हिन्दी' },
  hindi: { code: 'hin', label: 'हिन्दी' },
  hrv: { code: 'hrv', label: 'Hrvatski' },
  hun: { code: 'hun', label: 'Magyar' },
  hungarian: { code: 'hun', label: 'Magyar' },
  ice: { code: 'ice', label: 'Íslenska' },
  isl: { code: 'ice', label: 'Íslenska' },
  ind: { code: 'ind', label: 'Bahasa Indonesia' },
  indonesian: { code: 'ind', label: 'Bahasa Indonesia' },
  ita: { code: 'ita', label: 'Italiano' },
  italian: { code: 'ita', label: 'Italiano' },
  jav: { code: 'jav', label: 'Javanese' },
  kan: { code: 'kan', label: 'Kannada' },
  kaz: { code: 'kaz', label: 'Kazakh' },
  khm: { code: 'khm', label: 'Khmer' },
  kur: { code: 'kur', label: 'Kurdish' },
  lao: { code: 'lao', label: 'Lao' },
  lat: { code: 'lat', label: 'Latin' },
  lav: { code: 'lav', label: 'Latvian' },
  lit: { code: 'lit', label: 'Lithuanian' },
  mac: { code: 'mac', label: 'Macedonian' },
  mkd: { code: 'mac', label: 'Macedonian' },
  mal: { code: 'mal', label: 'Malayalam' },
  mar: { code: 'mar', label: 'Marathi' },
  may: { code: 'may', label: 'Bahasa Melayu' },
  msa: { code: 'may', label: 'Bahasa Melayu' },
  malay: { code: 'may', label: 'Bahasa Melayu' },
  mne: { code: 'mne', label: 'Montenegrin' },
  mni: { code: 'mni', label: 'Manipuri' },
  mon: { code: 'mon', label: 'Mongolian' },
  nep: { code: 'nep', label: 'Nepali' },
  nor: { code: 'nor', label: 'Norsk' },
  norwegian: { code: 'nor', label: 'Norsk' },
  pan: { code: 'pan', label: 'Punjabi' },
  per: { code: 'per', label: 'فارسی' },
  fas: { code: 'per', label: 'فارسی' },
  persian: { code: 'per', label: 'فارسی' },
  farsi: { code: 'per', label: 'فارسی' },
  pol: { code: 'pol', label: 'Polski' },
  polish: { code: 'pol', label: 'Polski' },
  por: { code: 'por', label: 'Português' },
  portuguese: { code: 'por', label: 'Português' },
  pus: { code: 'pus', label: 'Pashto' },
  rum: { code: 'rum', label: 'Română' },
  ron: { code: 'rum', label: 'Română' },
  romanian: { code: 'rum', label: 'Română' },
  rus: { code: 'rus', label: 'Русский' },
  russian: { code: 'rus', label: 'Русский' },
  sin: { code: 'sin', label: 'Sinhala' },
  slo: { code: 'slo', label: 'Slovenčina' },
  slk: { code: 'slo', label: 'Slovenčina' },
  slv: { code: 'slv', label: 'Slovenščina' },
  som: { code: 'som', label: 'Somali' },
  srp: { code: 'srp', label: 'Српски' },
  swa: { code: 'swa', label: 'Kiswahili' },
  swedish: { code: 'swe', label: 'Svenska' },
  swe: { code: 'swe', label: 'Svenska' },
  tam: { code: 'tam', label: 'Tamil' },
  tel: { code: 'tel', label: 'Telugu' },
  tha: { code: 'tha', label: 'ไทย' },
  thai: { code: 'tha', label: 'ไทย' },
  tib: { code: 'tib', label: 'Tibetan' },
  bod: { code: 'tib', label: 'Tibetan' },
  tur: { code: 'tur', label: 'Türkçe' },
  turkish: { code: 'tur', label: 'Türkçe' },
  ukr: { code: 'ukr', label: 'Українська' },
  ukrainian: { code: 'ukr', label: 'Українська' },
  urd: { code: 'urd', label: 'Urdu' },
  uzb: { code: 'uzb', label: 'Uzbek' },
  vie: { code: 'vie', label: 'Tiếng Việt' },
  vietnamese: { code: 'vie', label: 'Tiếng Việt' },
  yid: { code: 'yid', label: 'Yiddish' },
  zul: { code: 'zul', label: 'Zulu' },
};

const SUBTITLE_FLAGS: Record<string, 'forced' | 'hearingImpaired'> = {
  forced: 'forced',
  sdh: 'hearingImpaired',
  hi: 'hearingImpaired',
  cc: 'hearingImpaired',
};

export function getExtension(filePath: string): string {
  const name = getBaseName(filePath);
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

export function getBaseName(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function getDirectory(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(0, idx) : '';
}

export function getStem(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx > 0 ? fileName.slice(0, idx) : fileName;
}

const IGNORED_VIDEO_PATTERNS = [
  /^rarbg(?:\.com)?$/i,
  /(?:^|[._\-\s])sample(?:$|[._\-\s])/i,
];

export function classifyFile(filePath: string): FileKind {
  const name = getBaseName(filePath);
  // macOS AppleDouble resource forks (`._<name>`) and its index metadata files
  // are not media, whatever their extension.
  if (name.startsWith('._') || name === '.DS_Store' || name === '.metadata_never_index') {
    return 'other';
  }
  const ext = getExtension(filePath);
  if (VIDEO_EXTENSIONS.has(ext)) {
    const stem = getStem(getBaseName(filePath));
    const normPath = filePath.replace(/\\/g, '/').toLowerCase();
    if (
      normPath.includes('/sample/') ||
      normPath.includes('/extras/') ||
      IGNORED_VIDEO_PATTERNS.some((re) => re.test(stem))
    ) {
      return 'other';
    }
    return 'video';
  }
  if (SUBTITLE_EXTENSIONS.has(ext)) return 'subtitle';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  return 'other';
}

// Reads a track from `Artist/Album (Year)/01 - Title.flac`, with an optional `CD 2` or
// `Disc 2` folder under the album and an optional `2-01` disc prefix on the file. Null when
// neither the path nor the tags give enough information to file the track.
export function parseAudioPath(
  filePath: string,
  tags?: Partial<Pick<ParsedTrack, 'artist' | 'album' | 'discNumber' | 'trackNumber'>>,
): ParsedTrack | null {
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;

  let discNumber: number | undefined;
  const discFolder = parts[parts.length - 1]?.match(/^(?:cd|disc|disk)\s*(\d+)$/i);
  if (discFolder) {
    discNumber = Number(discFolder[1]);
    parts.pop();
  }
  const albumFolder = parts.pop()?.trim();
  const artist = parts.pop()?.trim() || tags?.artist;
  const albumYear = albumFolder?.match(/^(.*?)\s*[([](\d{4})[)\]]\s*$/);
  const album = albumYear?.[1]?.trim() || albumFolder || tags?.album;
  if (!artist || !album) return null;
  const numbered = getStem(fileName).match(/^(?:(\d)-)?(\d{1,3})(?:\s*[-._]\s*|\s+)(.+)$/);
  if (numbered?.[1]) discNumber = Number(numbered[1]);

  return {
    artist,
    album,
    year: albumYear ? Number(albumYear[2]) : undefined,
    title: (numbered?.[3] ?? getStem(fileName)).trim(),
    trackNumber: numbered ? Number(numbered[2]) : tags?.trackNumber,
    discNumber: discNumber ?? tags?.discNumber,
    container: getExtension(fileName),
  };
}

export function extractTmdbId(text: string): number | undefined {
  const match = text.match(/[\{\[\(]\s*tmdb(?:id)?[-=:](\d+)\s*[\}\]\)]/i);
  if (!match?.[1]) return undefined;
  const id = Number(match[1]);
  return Number.isFinite(id) && id > 0 ? id : undefined;
}

function stripTmdbTag(text: string): string {
  return text.replace(/[\{\[\(]\s*tmdb(?:id)?[-=:]\d+\s*[\}\]\)]/gi, '').trim();
}

function cleanTitle(raw: string): string {
  let s = stripTmdbTag(raw);
  // Cut off common release/codec tags
  s = s.replace(
    /[\.\s_-](?:2160p|1080p|720p|480p|4k|uhd|hdr10\+?|hdr|dv|dolby\.?vision|bluray|blu-ray|bdrip|remux|web-dl|webdl|webrip|hdtv|x264|x265|h\.?264|h\.?265|hevc|av1|aac|ac3|dts(?:-hd)?|atmos|truehd|10bit)\b.*/i,
    '',
  );
  // Replace dots/underscores with spaces when used as separators
  s = s.replace(/[._]+/g, ' ');
  s = s.replace(/\s*[-–—]\s*$/, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function extractTitleAndYear(raw: string): { title: string; year?: number } {
  const withoutTmdb = stripTmdbTag(raw);

  // Match "Title (2024)" or "Title [2024]"
  const parenMatch = withoutTmdb.match(/^(.+?)[\s._-]*[\(\[]((?:19|20)\d{2})[\)\]]/);
  if (parenMatch?.[1] && parenMatch[2]) {
    return {
      title: cleanTitle(parenMatch[1]),
      year: Number(parenMatch[2]),
    };
  }

  // Match "Title.2024.1080p..."
  const dotYearMatch = withoutTmdb.match(/^(.+?)[\s._-]+((?:19|20)\d{2})(?:[\s._-]|$)/);
  if (dotYearMatch?.[1] && dotYearMatch[2]) {
    const candidateTitle = cleanTitle(dotYearMatch[1]);
    if (candidateTitle.length > 0) {
      return {
        title: candidateTitle,
        year: Number(dotYearMatch[2]),
      };
    }
  }

  return { title: cleanTitle(withoutTmdb) };
}

function isSeasonFolder(name: string): number | null {
  const m = name.match(/^(?:season|s|第)\s*0*(\d+)\s*(?:季)?$/i);
  if (m?.[1]) return Number(m[1]);
  if (/^specials$/i.test(name.trim())) return 0;
  return null;
}

export function parseVideoPath(
  filePath: string,
  collectionTypeHint?: 'movies' | 'tvshows',
): ParsedVideo {
  const norm = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const parts = norm.split('/').filter(Boolean);
  const fileName = parts[parts.length - 1] ?? norm;
  const container = getExtension(fileName) || 'mkv';
  const stem = getStem(fileName);
  const dirs = parts.slice(0, -1);

  // Look for TMDB ID from filename first, then walk parent folders upward
  let tmdbId = extractTmdbId(stem);
  if (!tmdbId) {
    for (let i = dirs.length - 1; i >= 0; i--) {
      const found = extractTmdbId(dirs[i]!);
      if (found) {
        tmdbId = found;
        break;
      }
    }
  }

  // Check episode patterns in filename: S01E02, 1x02, or Season folder + Episode 02
  const sxeMatch = stem.match(/^(.*?)(?:[\s._-]+)?S(\d{1,2})E(\d{1,3})(?:E\d{1,3})?(.*)$/i);
  const xMatch = !sxeMatch
    ? stem.match(/^(.*?)(?:[\s._-]+)?(?<!\d)(\d{1,2})x(\d{1,3})(?!\d)(.*)$/i)
    : null;

  let seasonNumber: number | undefined;
  let episodeNumber: number | undefined;
  let prefixFromFile = '';
  let suffixFromFile = '';

  if (sxeMatch) {
    prefixFromFile = sxeMatch[1] ?? '';
    seasonNumber = Number(sxeMatch[2]);
    episodeNumber = Number(sxeMatch[3]);
    suffixFromFile = sxeMatch[4] ?? '';
  } else if (xMatch) {
    prefixFromFile = xMatch[1] ?? '';
    seasonNumber = Number(xMatch[2]);
    episodeNumber = Number(xMatch[3]);
    suffixFromFile = xMatch[4] ?? '';
  } else if (collectionTypeHint === 'tvshows') {
    // Check for "Season 01 / Episode 02.mkv" or "Season 01 / E02.mkv"
    const parentDir = dirs[dirs.length - 1];
    const dirSeason = parentDir ? isSeasonFolder(parentDir) : null;
    const epOnlyMatch = stem.match(/^(?:ep(?:isode)?|e)[\s._-]*0*(\d{1,3})(.*)$/i);
    if (dirSeason !== null && epOnlyMatch?.[1]) {
      seasonNumber = dirSeason;
      episodeNumber = Number(epOnlyMatch[1]);
      suffixFromFile = epOnlyMatch[2] ?? '';
    }
  }

  if (seasonNumber !== undefined && episodeNumber !== undefined) {
    // Determine series folder (skip Season XX folder if present)
    let seriesDirName: string | undefined;
    for (let i = dirs.length - 1; i >= 0; i--) {
      const seg = dirs[i]!;
      if (isSeasonFolder(seg) !== null) continue;
      seriesDirName = seg;
      break;
    }

    const seriesSource = seriesDirName || prefixFromFile || stem;
    const { title: seriesTitle, year: seriesYear } = extractTitleAndYear(seriesSource);

    const cleanedSuffix = cleanTitle(suffixFromFile.replace(/^[\s._-]+/, ''));
    const episodeTitle = cleanedSuffix.length > 0 ? cleanedSuffix : undefined;

    return {
      mediaType: 'episode',
      seriesTitle: seriesTitle || 'Unknown Series',
      seriesYear,
      tmdbId,
      seasonNumber,
      episodeNumber,
      episodeTitle,
      container,
    };
  }

  // Otherwise parse as Movie
  const fromFile = extractTitleAndYear(stem);
  const parentDir = dirs[dirs.length - 1];
  const fromDir = parentDir ? extractTitleAndYear(parentDir) : undefined;

  const title = fromFile.title || fromDir?.title || stem;
  const year = fromFile.year ?? fromDir?.year;

  return {
    mediaType: 'movie',
    title,
    year,
    tmdbId,
    container,
  };
}

const VARIANT_LANGUAGE_LABELS = {
  simplified: new Set(['simplified', '简体', '简中']),
  traditional: new Set(['traditional', '繁体', '繁中']),
};

export function parseSubtitlePath(filePath: string): ParsedSubtitle {
  const directory = getDirectory(filePath);
  const fileName = getBaseName(filePath);
  const codec = getExtension(fileName) || 'srt';
  const stem = getStem(fileName);

  const tokens = stem.split('.');
  const languageTokens = tokens.length === 1 ? tokens : tokens.slice(Math.max(1, tokens.length - 3));
  let language = 'und';
  let displayTitle = 'Unknown';
  let isDefault = false;
  let isForced = false;
  let hearingImpaired = false;

  for (const token of languageTokens) {
    for (const part of subtitleNameParts(token)) {
      const flag = SUBTITLE_FLAGS[part];
      if (part === 'default') isDefault = true;
      else if (flag === 'forced') isForced = true;
      else if (flag === 'hearingImpaired') hearingImpaired = true;
      else {
        const found = LANGUAGE_LABELS[part];
        if (found) {
          language = found.code;
          displayTitle = found.label;
        }
      }
    }
  }

  if (language === 'chi') {
    const named = tokens.flatMap(subtitleNameParts);
    if (named.some((part) => VARIANT_LANGUAGE_LABELS.simplified.has(part))) displayTitle = '简体中文';
    if (named.some((part) => VARIANT_LANGUAGE_LABELS.traditional.has(part))) displayTitle = '繁體中文';
  }
  if (isForced) displayTitle = `${displayTitle} (Forced)`;
  if (hearingImpaired) displayTitle = `${displayTitle} (SDH)`;

  return {
    directory,
    fileName,
    stem,
    codec,
    language,
    displayTitle,
    isDefault,
    isForced,
  };
}

function subtitleNameParts(token: string): string[] {
  return token
    .toLowerCase()
    .split(/[^\p{Letter}\p{Number}-]+/u)
    .filter(Boolean);
}

function underDirectory(directory: string, ancestor: string): boolean {
  return ancestor === '' || directory === ancestor || directory.startsWith(`${ancestor}/`);
}

export function subtitleOwnerOf(subtitlePath: string, videoPaths: readonly string[]): string | null {
  const directory = getDirectory(subtitlePath);
  const stem = getStem(getBaseName(subtitlePath)).toLowerCase();
  const byDirectory = new Map<string, string[]>();
  const named: { path: string; length: number }[] = [];

  for (const path of videoPaths) {
    const videoDirectory = getDirectory(path);
    const siblings = byDirectory.get(videoDirectory);
    if (siblings) siblings.push(path);
    else byDirectory.set(videoDirectory, [path]);

    const videoStem = getStem(getBaseName(path)).toLowerCase();
    const names = stem === videoStem || stem.startsWith(`${videoStem}.`) || stem.startsWith(`${videoStem}_`);
    if (names && underDirectory(directory, videoDirectory)) named.push({ path, length: videoStem.length });
  }

  if (named.length) {
    named.sort((a, b) => b.length - a.length || a.path.localeCompare(b.path));
    return named[0]!.path;
  }

  for (let current = directory; ; ) {
    const siblings = byDirectory.get(current);
    if (siblings) return siblings.length === 1 ? siblings[0]! : null;
    if (current === '') return null;
    current = getDirectory(current);
  }
}
