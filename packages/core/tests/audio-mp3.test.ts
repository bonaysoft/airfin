import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readAudioMetadata } from '../src/media/audio-metadata';
import type { StorageProvider } from '../src/storage';

// Three seconds of a sine tone, made with FFmpeg 9 and libmp3lame:
//   ffmpeg -f lavfi -i 'sine=frequency=523.25:sample_rate=22050:duration=3' \
//     -metadata title='Silver Tone' -metadata artist='Airfin Fixture' \
//     -metadata album='Preview Signals' -metadata track=2 -c:a libmp3lame -b:a 32k info-22khz.mp3
//   ffmpeg -f lavfi -i 'sine=frequency=440:sample_rate=44100:duration=3' -c:a libmp3lame -b:a 64k info-44khz.mp3
//   ffmpeg -f lavfi -i 'sine=frequency=440:sample_rate=44100:duration=3' -c:a libmp3lame -q:a 4 xing-vbr-44khz.mp3
function fixture(name: string) {
  return readFileSync(new URL(`./fixtures/mp3/${name}`, import.meta.url));
}

function read(data: Buffer) {
  const provider = {
    async readRange(_id: string, offset: number, length: number) {
      return data.subarray(offset, offset + length);
    },
  } as unknown as StorageProvider;
  return readAudioMetadata(provider, { remoteId: 'song', size: data.length, container: 'mp3' });
}

describe('MP3 duration [spec: music-5]', () => {
  it.each([
    // MPEG-2 CBR whose Info frame LAME writes at a higher bitrate than the audio frames.
    ['info-22khz.mp3'],
    ['info-44khz.mp3'],
    ['xing-vbr-44khz.mp3'],
  ])('reads about three seconds from %s', async (name) => {
    const audio = await read(fixture(name));
    expect(audio.unavailable).toBe(false);
    expect((audio.runtimeTicks ?? Number.NaN) / 10_000_000).toBeCloseTo(3, 0);
  });

  it('reads the tags of the 22.05 kHz file', async () => {
    expect(await read(fixture('info-22khz.mp3'))).toMatchObject({
      artist: 'Airfin Fixture', album: 'Preview Signals', trackNumber: 2,
    });
  });
});
