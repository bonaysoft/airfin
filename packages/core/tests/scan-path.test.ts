import { describe, expect, it } from 'vitest';
import { foldersBelow, readNamedTitle } from '../src/media/scan-path';

describe('scan paths [spec: matching-3]', () => {
  it('drops a bracketed year, whichever century, and keeps anything else in brackets', () => {
    expect(readNamedTitle('Pride and Prejudice (1853)').title).toBe('Pride and Prejudice');
    expect(readNamedTitle('Album(1984)Deluxe').title).toBe('Album Deluxe');
    expect(readNamedTitle('Album (1984 Tour)').title).toBe('Album (1984 Tour)');
    expect(readNamedTitle('Album (Part 1984)').title).toBe('Album (Part 1984)');
  });

  it('lists the folders between the scan root and the file', () => {
    expect(foldersBelow('Airtrove/Music/Radiohead/OK Computer/01.flac', 'Airtrove')).toEqual([
      'Music',
      'Radiohead',
      'OK Computer',
    ]);
  });
});
