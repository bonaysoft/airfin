import { type AudioMetadata, AudioReader, bytes, fourCC, readCover, tagNumber, ticks, uint24 } from './audio-reader';

function syncSafe(view: DataView, start: number): number {
  let value = 0;
  for (const byte of bytes(view, start, start + 4)) {
    if (byte & 128) return -1;
    value = (value << 7) | byte;
  }
  return value;
}

function decodeText(data: Uint8Array, encoding: number): string {
  const label = ['iso-8859-1', 'utf-16', 'utf-16be', 'utf-8'][encoding];
  if (!label) return '';
  if (encoding === 0) return Array.from(data, (byte) => String.fromCharCode(byte)).join('');
  // An ID3 UTF-16 string can carry either byte order.
  return new TextDecoder(encoding === 1 && data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : label)
    .decode(data);
}

async function id3Cover(reader: AudioReader, start: number, size: number, version: number) {
  const view = await reader.read(start, Math.min(size, 2048));
  if (!view || view.byteLength < 5) return;
  const data = bytes(view);
  const encoding = data[0]!;
  const typeAt = version === 2 ? 4 : data.indexOf(0, 1) + 1;
  if (typeAt <= 1 || data[typeAt] !== 3 || encoding > 3) return;
  const terminator = encoding === 1 || encoding === 2 ? 2 : 1;
  for (let pos = typeAt + 1; pos + terminator <= data.length; pos += terminator) {
    if (data[pos] === 0 && (terminator === 1 || data[pos + 1] === 0)) {
      const skip = pos + terminator;
      return readCover(reader, start + skip, size - skip);
    }
  }
}

async function id3Tags(
  reader: AudioReader, header: DataView, tags: AudioMetadata, end: number,
): Promise<void> {
  const version = header.getUint8(3);
  const flags = header.getUint8(5);
  if (version < 2 || version > 4 || (flags & 0x80) || (version === 2 && (flags & 0x40))) return;
  let offset = 10;
  if (flags & 0x40) {
    const extended = end >= 14 && await reader.read(offset, 4);
    if (!extended) return;
    const size = version === 3 ? 4 + extended.getUint32(0) : syncSafe(extended, 0);
    if (size < 6) return;
    offset += size;
  }
  const headerSize = version === 2 ? 6 : 10;
  for (let i = 0; i < 512 && offset + headerSize <= end; i++) {
    const frame = await reader.read(offset, headerSize);
    if (!frame) return;
    const name = String.fromCharCode(...bytes(frame, 0, version === 2 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(name)) return;
    const size = version === 2 ? uint24(frame, 3) : version === 3 ? frame.getUint32(4) : syncSafe(frame, 4);
    const start = offset + headerSize;
    if (size <= 0 || start + size > end) return;
    offset = start + size;
    // Frames carrying compression, encryption, grouping or unsynchronisation need decoding first.
    if (version !== 2 && frame.getUint8(9) !== 0) continue;
    if (name === 'APIC' || name === 'PIC') {
      tags.cover ??= await id3Cover(reader, start, size, version);
      continue;
    }
    if (!['TPE1', 'TP1', 'TALB', 'TAL', 'TPOS', 'TPA', 'TRCK', 'TRK'].includes(name) || size > 16 * 1024) continue;
    const field = await reader.read(start, size);
    if (!field) continue;
    const value = decodeText(bytes(field, 1), field.getUint8(0)).split('\0')[0]?.trim();
    if (!value) continue;
    switch (name) {
      case 'TP1': case 'TPE1': tags.artist ??= value; break;
      case 'TAL': case 'TALB': tags.album ??= value; break;
      case 'TPA': case 'TPOS': tags.discNumber ??= tagNumber(value); break;
      case 'TRK': case 'TRCK': tags.trackNumber ??= tagNumber(value); break;
    }
  }
}

const MPEG1_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MPEG2_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function mpegFrame(view: DataView) {
  const header = view.getUint32(0);
  const version = (header >>> 19) & 3;
  const layer = (header >>> 17) & 3;
  const rateIndex = (header >>> 10) & 3;
  if ((header >>> 21) !== 0x7ff || version === 1 || layer !== 1 || rateIndex === 3 || (header & 3) === 2) return null;

  const fullRate = version === 3;
  const samples = fullRate ? 1152 : 576;
  const rate = [44100, 48000, 32000][rateIndex]! / (fullRate ? 1 : version === 2 ? 2 : 4);
  const kbps = (fullRate ? MPEG1_KBPS : MPEG2_KBPS)[(header >>> 12) & 15];
  if (!kbps) return null;
  const mono = ((header >>> 6) & 3) === 3;
  const sideInfo = fullRate ? (mono ? 17 : 32) : (mono ? 9 : 17);
  const crcBytes = (header & 0x10000) ? 0 : 2;
  const frameBytes = samples / 8 * kbps * 1000 / rate;
  const frameLength = Math.floor(frameBytes) + ((header >>> 9) & 1);
  const xingOffset = 4 + crcBytes + sideInfo;
  if (frameLength <= xingOffset) return null;
  return { rate, samples, kbps, frameBytes, frameLength, xingOffset };
}

async function mp3Duration(reader: AudioReader, start: number): Promise<number | undefined> {
  const firstHeader = await reader.read(start, 4);
  const first = firstHeader && mpegFrame(firstHeader);
  if (!first) return;
  const firstFrame = await reader.read(start, first.frameLength);
  if (!firstFrame) return;

  let end = reader.size;
  // A trailing ID3v1 tag is not part of the MPEG frames.
  if (end - start >= 128) {
    const tail = await reader.read(end - 128, 3);
    if (tail && String.fromCharCode(...bytes(tail)) === 'TAG') end -= 128;
  }

  let frames = 0;
  let sameBitrate = true;
  let offset = start;
  let second: typeof first | undefined;
  while (frames < 24 && offset < end) {
    const header = await reader.read(offset, 4);
    const frame = header && mpegFrame(header);
    if (!frame || frame.rate !== first.rate || frame.samples !== first.samples || offset + frame.frameLength > end) return;
    sameBitrate &&= frame.kbps === first.kbps;
    if (frames === 1) second = frame;
    offset += frame.frameLength;
    frames++;
  }
  if (frames < 2 || !second) return;

  const audioBytes = end - start;
  const xing = first.xingOffset;
  const marker = xing + 8 <= firstFrame.byteLength ? fourCC(firstFrame, xing) : '';
  if (marker === 'Xing' || marker === 'Info') {
    const flags = firstFrame.getUint32(xing + 4);
    const fieldsEnd = xing + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) +
      (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    if (fieldsEnd > firstFrame.byteLength) return;
    if (flags & 1) {
      const count = firstFrame.getUint32(xing + 8);
      const declaredBytes = flags & 2 ? firstFrame.getUint32(xing + 12) : audioBytes;
      const [minKbps, maxKbps] = first.samples === 1152 ? [32, 320] : [8, 160];
      const bytesAtKbps = first.samples * 125 / first.rate;
      // An Info frame marks constant bitrate, but the encoder may write the Info frame itself at a
      // higher bitrate when one audio frame is too small to hold it, as LAME does at 22.05 kHz.
      const minFrameBytes = marker === 'Info' ? Math.floor(second.frameBytes) : Math.floor(bytesAtKbps * minKbps);
      const maxFrameBytes = marker === 'Info' ? Math.floor(second.frameBytes) + 1 : Math.floor(bytesAtKbps * maxKbps) + 1;
      const observed = offset - start;
      const remaining = count - frames;
      // Some encoders omit the metadata frame from the count.
      if (declaredBytes > audioBytes || declaredBytes < observed || remaining < -1 ||
          observed + remaining * minFrameBytes > declaredBytes ||
          observed + (remaining + 1) * maxFrameBytes < declaredBytes ||
          (offset === end && count !== frames && count !== frames - 1)) return;
      return ticks(count * first.samples, first.rate);
    }
  }

  if (offset === end) return ticks(frames * first.samples, first.rate);
  if (!sameBitrate) return;
  const count = Math.round(audioBytes / first.frameBytes);
  if (count * Math.floor(first.frameBytes) > audioBytes ||
      count * Math.ceil(first.frameBytes) < audioBytes) return;
  return ticks(count * first.samples, first.rate);
}

export async function readMp3(reader: AudioReader): Promise<AudioMetadata> {
  const tags: AudioMetadata = {};
  let start = 0;
  const header = await reader.read(0, 10);
  if (!header) return tags;
  if (String.fromCharCode(...bytes(header, 0, 3)) === 'ID3') {
    const size = syncSafe(header, 6);
    const footer = header.getUint8(3) === 4 && (header.getUint8(5) & 16);
    start = 10 + size + (footer ? 10 : 0);
    if (size < 0 || start >= reader.size) return tags;
    await id3Tags(reader, header, tags, 10 + size);
  }
  tags.runtimeTicks = await mp3Duration(reader, start);
  return tags;
}
