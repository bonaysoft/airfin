import { type AudioMetadata, AudioReader, bytes, fourCC, readCover, tagNumber, ticks, uint24 } from './audio-reader';

function vorbisComments(view: DataView): AudioMetadata {
  let offset = 0;
  const nextLength = () => {
    if (offset + 4 > view.byteLength) return null;
    const size = view.getUint32(offset, true);
    offset += 4;
    return size;
  };
  const vendor = nextLength();
  if (vendor === null) return {};
  offset += vendor;
  const count = nextLength();
  if (count === null || count > (view.byteLength - offset) / 4) return {};
  const tags: AudioMetadata = {};
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const size = nextLength();
    if (size === null || offset + size > view.byteLength) return {};
    const text = decoder.decode(bytes(view, offset, offset + size));
    offset += size;
    const split = text.indexOf('=');
    if (split < 0) continue;
    const value = text.slice(split + 1).trim();
    if (!value) continue;
    switch (text.slice(0, split).toUpperCase()) {
      case 'ARTIST': tags.artist ??= value; break;
      case 'ALBUM': tags.album ??= value; break;
      case 'DISCNUMBER': tags.discNumber ??= tagNumber(value); break;
      case 'TRACKNUMBER': tags.trackNumber ??= tagNumber(value); break;
    }
  }
  return tags;
}

async function flacCover(reader: AudioReader, start: number, end: number) {
  const header = start + 8 <= end && await reader.read(start, 8);
  if (!header || header.getUint32(0) !== 3) return;
  const descriptionAt = start + 8 + header.getUint32(4);
  const description = descriptionAt + 4 <= end && await reader.read(descriptionAt, 4);
  if (!description) return;
  const dimensionsAt = descriptionAt + 4 + description.getUint32(0);
  const dimensions = dimensionsAt + 20 <= end && await reader.read(dimensionsAt, 20);
  if (!dimensions) return;
  const length = dimensions.getUint32(16);
  if (dimensionsAt + 20 + length === end) return readCover(reader, dimensionsAt + 20, length);
}

function validFrameHeader(view: DataView): boolean {
  if ((view.getUint16(0) & 0xfffe) !== 0xfff8) return false;
  const blockSize = view.getUint8(2) >> 4;
  const sampleRate = view.getUint8(2) & 15;
  const channel = view.getUint8(3) >> 4;
  if (blockSize === 0 || sampleRate === 15 || channel > 10 || (view.getUint8(3) & 1)) return false;
  // The frame/sample number is a UTF-8-style integer, followed by optional size/rate fields.
  const number = view.getUint8(4);
  let end = 5;
  if (number >= 0x80) {
    const leadingOnes = Math.clz32(((~number & 255) << 24) >>> 0);
    if (leadingOnes < 2 || leadingOnes > 7) return false;
    for (let i = 1; i < leadingOnes; i++, end++) {
      if (end >= view.byteLength || (view.getUint8(end) & 0xc0) !== 0x80) return false;
    }
  }
  end += blockSize === 6 ? 1 : blockSize === 7 ? 2 : 0;
  end += sampleRate === 12 ? 1 : sampleRate === 13 || sampleRate === 14 ? 2 : 0;
  if (end >= view.byteLength) return false;
  let crc = 0;
  for (let i = 0; i < end; i++) {
    crc ^= view.getUint8(i);
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x80 ? 7 : 0)) & 255;
  }
  return crc === view.getUint8(end);
}

export async function readFlac(reader: AudioReader): Promise<AudioMetadata> {
  const first = await reader.read(0, 42);
  if (!first || fourCC(first, 0) !== 'fLaC' || (first.getUint8(4) & 127) !== 0 || uint24(first, 5) !== 34) return {};
  const minBlockSize = first.getUint16(8);
  const maxBlockSize = first.getUint16(10);
  const minFrameSize = uint24(first, 12);
  const maxFrameSize = uint24(first, 15);
  const rate = first.getUint32(18) >>> 12;
  const samples = Number(first.getBigUint64(18) & 0xfffffffffn);
  const tags: AudioMetadata = {};
  let offset = 42;
  let last = Boolean(first.getUint8(4) & 128);
  for (let i = 0; !last && i < 128; i++) {
    const block = await reader.read(offset, 4);
    if (!block) return tags;
    const flag = block.getUint8(0);
    const size = uint24(block, 1);
    const start = offset + 4;
    const end = start + size;
    if (end > reader.size || (flag & 127) === 127 || (flag & 127) === 0) return tags;

    if ((flag & 127) === 4 && size <= 64 * 1024) {
      const comments = await reader.read(start, size);
      if (comments) Object.assign(tags, vorbisComments(comments));
    } else if ((flag & 127) === 6 && !tags.cover) {
      tags.cover = await flacCover(reader, start, end);
    }
    offset = end;
    last = Boolean(flag & 128);
  }

  if (!last || minBlockSize < 16 || maxBlockSize < minBlockSize || rate === 0 ||
      (maxFrameSize > 0 && minFrameSize > maxFrameSize) || reader.size - offset < Math.max(6, minFrameSize)) {
    return tags;
  }
  const frame = await reader.read(offset, Math.min(16, reader.size - offset));
  if (frame && validFrameHeader(frame)) tags.runtimeTicks = ticks(samples, rate);
  return tags;
}
