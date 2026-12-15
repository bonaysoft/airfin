const ascii = (value: string) => Buffer.from(value, 'latin1');

function uint32(value: number, littleEndian = false) {
  const bytes = Buffer.alloc(4);
  if (littleEndian) bytes.writeUInt32LE(value);
  else bytes.writeUInt32BE(value);
  return bytes;
}

function synchsafe(value: number) {
  return Buffer.from([value >> 21, (value >> 14) & 127, (value >> 7) & 127, value & 127]);
}

const taggedArtist = 'Tag Artist';
const taggedAlbum = 'Tag Album';
export const cover = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPW8AAAAASUVORK5CYII=',
  'base64',
);

export function mp3(kind: 'Xing' | 'Info' | 'CBR' = 'Xing', version: 2 | 3 | 4 = 4) {
  const tag = (name: string, data: Buffer) =>
    Buffer.concat([
      ascii(name),
      version === 2
        ? uint32(data.length).subarray(1)
        : Buffer.concat([version === 4 ? synchsafe(data.length) : uint32(data.length), Buffer.alloc(2)]),
      data,
    ]);
  const tags = Buffer.concat([
    tag(version === 2 ? 'TP1' : 'TPE1', ascii('\0' + taggedArtist)),
    tag(version === 2 ? 'TAL' : 'TALB', ascii('\0' + taggedAlbum)),
    tag(version === 2 ? 'TPA' : 'TPOS', ascii('\x002/3')),
    tag(version === 2 ? 'TRK' : 'TRCK', ascii('\x007/10')),
    tag(version === 2 ? 'PIC' : 'APIC', Buffer.concat([
      ascii(version === 2 ? '\0PNG\x03\0' : '\0image/png\0\x03\0'), cover,
    ])),
  ]);
  const tagHeader = Buffer.concat([ascii('ID3'), Buffer.from([version, 0, 0]), synchsafe(tags.length)]);
  // MPEG-1 Layer III mono, 128 kbps, 48 kHz, 384 bytes and 1152 samples per frame.
  const audio = Buffer.alloc(250 * 384);
  for (let at = 0; at < audio.length; at += 384) audio.set([0xff, 0xfb, 0x94, 0xc4], at);
  if (kind !== 'CBR') {
    audio.write(kind, 21);
    audio.writeUInt32BE(3, 25);
    audio.writeUInt32BE(250, 29);
    audio.writeUInt32BE(audio.length, 33);
  }
  return Buffer.concat([tagHeader, tags, audio]);
}

export function flac() {
  const block = (type: number, value: Buffer) =>
    Buffer.concat([Buffer.from([type]), uint32(value.length).subarray(1), value]);
  const streamInfo = Buffer.alloc(34);
  streamInfo.writeUInt16BE(4096, 0);
  streamInfo.writeUInt16BE(4096, 2);
  streamInfo.writeBigUInt64BE((48_000n << 44n) | (15n << 36n) | 288_000n, 10);
  const comments = ['ARTIST=' + taggedArtist, 'ALBUM=' + taggedAlbum, 'DISCNUMBER=2/3', 'TRACKNUMBER=7'];
  const lengthPrefixed = (value: string) =>
    Buffer.concat([uint32(Buffer.byteLength(value), true), Buffer.from(value)]);
  const tags = Buffer.concat([
    lengthPrefixed('fixture'), uint32(comments.length, true), ...comments.map(lengthPrefixed),
  ]);
  const picture = Buffer.concat([
    uint32(3), uint32(9), ascii('image/png'), Buffer.alloc(20), uint32(cover.length), cover,
  ]);
  // Fixed-block frame zero with 4096 samples at 48 kHz and a CRC-8 of 0x28.
  const frames = Buffer.alloc(200_000);
  frames.set([0xff, 0xf8, 0xca, 0x08, 0x00, 0x28]);
  return Buffer.concat([ascii('fLaC'), block(0, streamInfo), block(4, tags), block(0x86, picture), frames]);
}

export function m4a({ fastStart = true, longDuration = false } = {}) {
  const box = (type: string, value: Buffer) =>
    Buffer.concat([uint32(value.length + 8), ascii(type), value]);
  const data = (key: string, type: number, value: Buffer) =>
    box(key, box('data', Buffer.concat([uint32(type), Buffer.alloc(4), value])));
  const movieHeader = Buffer.alloc(longDuration ? 112 : 100);
  movieHeader[0] = longDuration ? 1 : 0;
  movieHeader.writeUInt32BE(1000, longDuration ? 20 : 12);
  if (longDuration) movieHeader.writeBigUInt64BE(6000n, 24);
  else movieHeader.writeUInt32BE(6000, 16);
  const tags = box('ilst', Buffer.concat([
    data('©ART', 1, Buffer.from(taggedArtist)),
    data('©alb', 1, Buffer.from(taggedAlbum)),
    data('disk', 0, Buffer.from([0, 0, 0, 2, 0, 3])),
    data('trkn', 0, Buffer.from([0, 0, 0, 7, 0, 10, 0, 0])),
    data('covr', 14, cover),
  ]));
  const movie = box('moov', Buffer.concat([
    box('mvhd', movieHeader), box('udta', box('meta', Buffer.concat([Buffer.alloc(4), tags]))),
  ]));
  const audio = box('mdat', Buffer.alloc(200_000));
  return Buffer.concat([box('ftyp', ascii('M4A \0\0\0\0M4A ')), ...(fastStart ? [movie, audio] : [audio, movie])]);
}
