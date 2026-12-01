import { describe, expect, it } from 'vitest';
import {
  classifyFile,
  parseSubtitlePath,
  parseVideoPath,
  subtitleMatchesVideo,
} from '../src/media/parser';

describe('media filename & directory parser', () => {
  it('classifies video, subtitle, and other files', () => {
    expect(classifyFile('Movies/Inception (2010).mkv')).toBe('video');
    expect(classifyFile('Movies/Inception (2010).zh-CN.srt')).toBe('subtitle');
    expect(classifyFile('Movies/Inception (2010)/movie.nfo')).toBe('other');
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

  it('parses subtitle language, forced/default flags, and matches sibling video', () => {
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

    expect(
      subtitleMatchesVideo(
        'Movies/Inception (2010)/Inception (2010).zh-CN.default.srt',
        'Movies/Inception (2010)/Inception (2010).mkv',
      ),
    ).toBe(true);
    expect(
      subtitleMatchesVideo(
        'Movies/Other/Inception (2010).zh-CN.srt',
        'Movies/Inception (2010)/Inception (2010).mkv',
      ),
    ).toBe(false);
  });
});
