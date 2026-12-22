import { describe, expect, it } from 'vitest';
import {
  classifyFile,
  parseSubtitlePath,
  parseVideoPath,
  subtitleOwnerOf,
} from '../src/media/parser';

describe('media filename & directory parser', () => {
  it('classifies video, subtitle, and other files', () => {
    expect(classifyFile('Movies/Inception (2010).mkv')).toBe('video');
    expect(classifyFile('Movies/Inception (2010).zh-CN.srt')).toBe('subtitle');
    expect(classifyFile('Movies/Inception (2010)/movie.nfo')).toBe('other');
  });

  it('ignores macOS AppleDouble forks and index metadata files', () => {
    expect(
      classifyFile(
        'movies/In Time (2011)/._In.Time.2011.1080p.Brrip.x264.Deceit.YIFY.mp4',
      ),
    ).toBe('other');
    expect(classifyFile('movies/In Time (2011)/.DS_Store')).toBe('other');
    expect(classifyFile('movies/In Time (2011)/.metadata_never_index')).toBe('other');
  });

  it('parses movie with {tmdb-...} tag and year', () => {
    const parsed = parseVideoPath('Inception (2010) {tmdb-27205}.mkv', 'movies');
    expect(parsed).toEqual({
      mediaType: 'movie',
      title: 'Inception',
      year: 2010,
      tmdbId: 27205,
      container: 'mkv',
    });
  });

  it('parses movie with [tmdbid-...] tag in folder and release tags in filename', () => {
    const parsed = parseVideoPath(
      'Dune Part Two (2024) [tmdbid-693134]/Dune.Part.Two.2024.2160p.BluRay.x265.mp4',
      'movies',
    );
    expect(parsed).toEqual({
      mediaType: 'movie',
      title: 'Dune Part Two',
      year: 2024,
      tmdbId: 693134,
      container: 'mp4',
    });
  });

  it('parses TV episode in Show/Season 01/S01E01 format with tmdb tag', () => {
    const parsed = parseVideoPath(
      'Breaking Bad (2008) {tmdb-1396}/Season 01/S01E01 - Pilot.mkv',
      'tvshows',
    );
    expect(parsed).toEqual({
      mediaType: 'episode',
      seriesTitle: 'Breaking Bad',
      seriesYear: 2008,
      tmdbId: 1396,
      seasonNumber: 1,
      episodeNumber: 1,
      episodeTitle: 'Pilot',
      container: 'mkv',
    });
  });

  it('parses TV episode in 1x02 format', () => {
    const parsed = parseVideoPath('Severance (2022)/Severance.1x02.Half.Loop.1080p.WEB-DL.mkv');
    expect(parsed).toEqual({
      mediaType: 'episode',
      seriesTitle: 'Severance',
      seriesYear: 2022,
      tmdbId: undefined,
      seasonNumber: 1,
      episodeNumber: 2,
      episodeTitle: 'Half Loop',
      container: 'mkv',
    });
  });

  it('reads a film resolution as part of the film title, not as an episode [spec: matching-3]', () => {
    for (const resolution of ['1920x1080', '1280x720', '3840x2160']) {
      const parsed = parseVideoPath(
        `Movies/Inception (2010) (${resolution}).mkv`,
        'tvshows',
      );
      expect(parsed).toEqual({
        mediaType: 'movie',
        title: 'Inception',
        year: 2010,
        tmdbId: undefined,
        container: 'mkv',
      });
    }
  });

  it('reads 1x02 as season 1 episode 2 with or without a separator [spec: matching-3]', () => {
    expect(parseVideoPath('Show - 1x02.mkv', 'tvshows')).toEqual({
      mediaType: 'episode',
      seriesTitle: 'Show',
      seriesYear: undefined,
      tmdbId: undefined,
      seasonNumber: 1,
      episodeNumber: 2,
      episodeTitle: undefined,
      container: 'mkv',
    });
    expect(parseVideoPath('Show 01x02.mkv', 'tvshows')).toEqual({
      mediaType: 'episode',
      seriesTitle: 'Show',
      seriesYear: undefined,
      tmdbId: undefined,
      seasonNumber: 1,
      episodeNumber: 2,
      episodeTitle: undefined,
      container: 'mkv',
    });
  });

  it('[spec: matching-9] parses an episode numbered 1000 or higher', () => {
    const parsed = parseVideoPath('One Piece/Season 21/One Piece - S21E1100.mkv', 'tvshows');
    expect(parsed).toEqual({
      mediaType: 'episode',
      seriesTitle: 'One Piece',
      seriesYear: undefined,
      tmdbId: undefined,
      seasonNumber: 21,
      episodeNumber: 1100,
      episodeTitle: undefined,
      container: 'mkv',
    });
  });

  it('[spec: matching-9] keeps S01E02, S1E2 and S01E02E03 episode numbers', () => {
    for (const [path, seasonNumber, episodeNumber] of [
      ['Show/Season 01/Show - S01E02.mkv', 1, 2],
      ['Show/Season 01/Show - S1E2.mkv', 1, 2],
      ['Show/Season 01/Show - S01E02E03.mkv', 1, 2],
    ] as const) {
      expect(parseVideoPath(path, 'tvshows')).toMatchObject({
        mediaType: 'episode',
        seriesTitle: 'Show',
        seasonNumber,
        episodeNumber,
        episodeTitle: undefined,
        container: 'mkv',
      });
    }
  });

  it('[spec: matching-9] does not swallow a codec or resolution token into the episode number', () => {
    for (const path of [
      'Show/Season 01/Show - S01E02 1080p.mkv',
      'Show/Season 01/Show - S01E02.x264.mkv',
    ]) {
      expect(parseVideoPath(path, 'tvshows')).toMatchObject({
        mediaType: 'episode',
        seriesTitle: 'Show',
        seasonNumber: 1,
        episodeNumber: 2,
        container: 'mkv',
      });
    }
  });

  it('parses subtitle language and flags from the words a release uses', () => {
    const zh = parseSubtitlePath('Movies/Inception (2010)/Inception (2010).zh-CN.default.srt');
    expect(zh.language).toBe('chi');
    expect(zh.displayTitle).toBe('简体中文');
    expect(zh.isDefault).toBe(true);
    expect(zh.isForced).toBe(false);
    expect(zh.codec).toBe('srt');

    const enForced = parseSubtitlePath('Shows/Severance/Season 01/S01E01.eng.forced.vtt');
    expect(enForced.language).toBe('eng');
    expect(enForced.isForced).toBe(true);
    expect(enForced.displayTitle).toBe('English (Forced)');

    expect(parseSubtitlePath('movies/Arrival (2016)/Subs/English.srt')).toMatchObject({
      language: 'eng',
      displayTitle: 'English',
    });
    expect(parseSubtitlePath('movies/Arrival (2016)/Subs/English(SDH).srt').displayTitle).toBe('English (SDH)');
    expect(parseSubtitlePath('movies/Frozen II (2019)/Subs/ara.srt')).toMatchObject({
      language: 'ara',
      displayTitle: 'العربية',
    });
    expect(parseSubtitlePath('movies/Swapped (2026)/Subs/Simplified.chi.srt').displayTitle).toBe('简体中文');
    expect(parseSubtitlePath('movies/Swapped (2026)/Subs/Traditional.chi.srt').displayTitle).toBe('繁體中文');
    expect(parseSubtitlePath('movies/Pay It Forward (2000)/Subs/Canadian.fre.srt')).toMatchObject({
      language: 'fre',
      displayTitle: 'Français',
    });
  });

  it('leaves a subtitle whose name carries no language unknown', () => {
    const named = parseSubtitlePath('movies/Frozen II (2019)/Frozen.II.2019.1080p.BluRay.x264.AAC5.1-[YTS.MX].srt');
    expect(named).toMatchObject({ language: 'und', displayTitle: 'Unknown' });
    expect(parseSubtitlePath('movies/Ita (1987)/Ita.1987.1080p.srt')).toMatchObject({ language: 'und' });
  });

  it('gives a subtitle the video it belongs to', () => {
    const arrival = 'movies/Arrival (2016)/Arrival (2016).mp4';
    expect(
      subtitleOwnerOf('movies/Arrival (2016)/Arrival (2016).zh-CN.default.srt', [
        arrival,
        'movies/Inception (2010)/Inception (2010).mkv',
      ]),
    ).toBe(arrival);
    expect(subtitleOwnerOf('movies/Arrival (2016)/Subs/English.srt', [arrival])).toBe(arrival);
    expect(
      subtitleOwnerOf('movies/Arrival (2016)/Subs/2_English.srt', ['movies/Arrival (2016)/Arrival.2016.1080p.mkv']),
    ).toBe('movies/Arrival (2016)/Arrival.2016.1080p.mkv');
  });

  it('refuses a subtitle two videos could own', () => {
    expect(
      subtitleOwnerOf('movies/Other/Inception (2010).zh-CN.srt', [
        'movies/Inception (2010)/Inception (2010).mkv',
      ]),
    ).toBeNull();
    expect(
      subtitleOwnerOf('tv/Severance/Season 01/Subs/English.srt', [
        'tv/Severance/Season 01/S01E01.mkv',
        'tv/Severance/Season 01/S01E02.mkv',
      ]),
    ).toBeNull();
    expect(
      subtitleOwnerOf('tv/Severance/Season 01/Subs/S01E02.eng.srt', [
        'tv/Severance/Season 01/S01E01.mkv',
        'tv/Severance/Season 01/S01E02.mkv',
      ]),
    ).toBe('tv/Severance/Season 01/S01E02.mkv');
  });
});
