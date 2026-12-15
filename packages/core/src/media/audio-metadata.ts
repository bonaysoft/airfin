import type { StorageProvider } from '../storage';
import { readFlac } from './audio-flac';
import { readM4a } from './audio-m4a';
import { readMp3 } from './audio-mp3';
import { AudioReader, type AudioMetadata } from './audio-reader';

export const AUDIO_PROBE_CONTAINERS = ['mp3', 'flac', 'm4a'] as const;

export async function readAudioMetadata(
  provider: StorageProvider | undefined, file: { remoteId: string; size: number; container: string },
): Promise<AudioMetadata & { unavailable?: boolean }> {
  if (!provider?.readRange || !Number.isSafeInteger(file.size) || file.size <= 0) return { unavailable: true };
  const readRange = provider.readRange.bind(provider);
  const reader = new AudioReader(file.size, (offset, length) => readRange(file.remoteId, offset, length));
  const read = file.container === 'mp3' ? readMp3 : file.container === 'flac' ? readFlac : file.container === 'm4a' ? readM4a : null;
  const audio = read ? await read(reader) : {};
  return { ...audio, unavailable: reader.unavailable };
}
