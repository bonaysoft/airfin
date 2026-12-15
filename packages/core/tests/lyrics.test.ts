import { describe, expect, it } from 'vitest';
import { formatLyricDto } from '../src/lyrics';

describe('music-4: lyrics as a LyricDto', () => {
  it('moves LRC lines earlier by its offset and keeps them in time order', () => {
    expect(formatLyricDto('﻿[offset:+500]\r\n[01:02.3]Late\r\n[00:00.20]Early\r\n[00:10:50]\r\n')).toEqual({
      Metadata: { IsSynced: true },
      Lyrics: [
        { Text: 'Early', Start: 0 },
        { Text: '', Start: 100_000_000 },
        { Text: 'Late', Start: 618_000_000 },
      ],
    });
  });

  it('reads stamps with no words as plain text', () => {
    expect(formatLyricDto('[00:01.00]\nOnly words')).toEqual({
      Metadata: { IsSynced: false },
      Lyrics: [{ Text: '[00:01.00]' }, { Text: 'Only words' }],
    });
  });
});
