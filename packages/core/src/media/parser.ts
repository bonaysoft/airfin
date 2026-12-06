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

const LANGUAGE_MAP: Record<string, { code: string; label: string }> = {
  zh: { code: 'chi', label: '中文' },
  'zh-cn': { code: 'chi', label: '简体中文' },
  'zh-hans': { code: 'chi', label: '简体中文' },
  chs: { code: 'chi', label: '简体中文' },
  sc: { code: 'chi', label: '简体中文' },
  chi: { code: 'chi', label: '中文' },
  zho: { code: 'chi', label: '中文' },
  'zh-tw': { code: 'chi', label: '繁體中文' },
  'zh-hk': { code: 'chi', label: '繁體中文' },
  'zh-hant': { code: 'chi', label: '繁體中文' },
  cht: { code: 'chi', label: '繁體中文' },
  tc: { code: 'chi', label: '繁體中文' },
  en: { code: 'eng', label: 'English' },
  eng: { code: 'eng', label: 'English' },
  'en-us': { code: 'eng', label: 'English' },
  ja: { code: 'jpn', label: '日本語' },
  jp: { code: 'jpn', label: '日本語' },
  jpn: { code: 'jpn', label: '日本語' },
  ko: { code: 'kor', label: '한국어' },
  kor: { code: 'kor', label: '한국어' },
  fr: { code: 'fre', label: 'Français' },
  fre: { code: 'fre', label: 'Français' },
  de: { code: 'ger', label: 'Deutsch' },
  ger: { code: 'ger', label: 'Deutsch' },
  es: { code: 'spa', label: 'Español' },
  spa: { code: 'spa', label: 'Español' },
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
// the path has no artist and album folders to read.
export function parseAudioPath(filePath: string): ParsedTrack | null {
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;

  let discNumber: number | undefined;
  const discFolder = parts[parts.length - 1]?.match(/^(?:cd|disc|disk)\s*(\d+)$/i);
  if (discFolder) {
    discNumber = Number(discFolder[1]);
    parts.pop();
  }
  const albumFolder = parts.pop();
  const artist = parts.pop();
  if (!albumFolder || !artist) return null;

  const albumYear = albumFolder.match(/^(.*?)\s*[([](\d{4})[)\]]\s*$/);
  const numbered = getStem(fileName).match(/^(?:(\d)-)?(\d{1,3})(?:\s*[-._]\s*|\s+)(.+)$/);
  if (numbered?.[1]) discNumber = Number(numbered[1]);

  return {
    artist: artist.trim(),
    album: (albumYear?.[1] || albumFolder).trim(),
    year: albumYear ? Number(albumYear[2]) : undefined,
    title: (numbered?.[3] ?? getStem(fileName)).trim(),
    trackNumber: numbered ? Number(numbered[2]) : undefined,
    discNumber,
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
    ? stem.match(/^(.*?)(?:[\s._-]+)?(\d{1,2})x(\d{1,3})(.*)$/i)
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

export function parseSubtitlePath(filePath: string): ParsedSubtitle {
  const directory = getDirectory(filePath);
  const fileName = getBaseName(filePath);
  const codec = getExtension(fileName) || 'srt';
  const stem = getStem(fileName);

  // Parse trailing dot-separated tokens for language / flags
  const tokens = stem.split('.');
  let language = 'und';
  let displayTitle = 'Unknown';
  let isDefault = false;
  let isForced = false;

  // Inspect up to last 3 tokens (avoiding first token which is the base title)
  for (let i = tokens.length - 1; i >= Math.max(1, tokens.length - 3); i--) {
    const tok = tokens[i]!.toLowerCase().trim();
    if (tok === 'default') {
      isDefault = true;
    } else if (tok === 'forced') {
      isForced = true;
    } else if (LANGUAGE_MAP[tok]) {
      language = LANGUAGE_MAP[tok]!.code;
      displayTitle = LANGUAGE_MAP[tok]!.label;
    }
  }

  if (isForced) {
    displayTitle = `${displayTitle} (Forced)`;
  }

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

export function subtitleMatchesVideo(subtitlePath: string, videoPath: string): boolean {
  if (getDirectory(subtitlePath) !== getDirectory(videoPath)) {
    return false;
  }
  const videoStem = getStem(getBaseName(videoPath)).toLowerCase();
  const subStem = getStem(getBaseName(subtitlePath)).toLowerCase();
  return subStem === videoStem || subStem.startsWith(`${videoStem}.`) || subStem.startsWith(`${videoStem}_`);
}
