import { type AudioMetadata, AudioReader, bytes, fourCC, readCover, ticks } from './audio-reader';

interface Atom {
  type: string;
  start: number;
  end: number;
}

// Follow atom lengths so a trailing moov can be reached without reading the intervening mdat.
async function* atoms(reader: AudioReader, start: number, end: number): AsyncGenerator<Atom> {
  for (let offset = start, count = 0; offset < end && count < 512; count++) {
    const header = end - offset >= 8 && await reader.read(offset, 8);
    if (!header) return;
    const type = fourCC(header, 4);
    let size = header.getUint32(0);
    let body = offset + 8;
    if (size === 1) {
      const extended = end - body >= 8 && await reader.read(body, 8);
      if (!extended) return;
      size = Number(extended.getBigUint64(0));
      body += 8;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < body - offset || size > end - offset) return;
    yield { type, start: body, end: offset + size };
    offset += size;
  }
}

async function readIlst(reader: AudioReader, start: number, end: number, tags: AudioMetadata) {
  for await (const tag of atoms(reader, start, end)) {
    if (!['©ART', 'aART', '©alb', 'disk', 'trkn', 'covr'].includes(tag.type)) continue;
    for await (const data of atoms(reader, tag.start, tag.end)) {
      if (data.type !== 'data' || data.end - data.start < 8) continue;
      const body = data.start + 8;
      const length = data.end - body;
      if (tag.type === 'covr') {
        tags.cover ??= await readCover(reader, body, length);
      } else if (tag.type === 'disk' || tag.type === 'trkn') {
        const field = length >= 4 && await reader.read(body, 4);
        const value = field && field.getUint16(2);
        if (value && tag.type === 'disk') tags.discNumber ??= value;
        if (value && tag.type === 'trkn') tags.trackNumber ??= value;
      } else if (length <= 16 * 1024) {
        const field = await reader.read(data.start, length + 8);
        const kind = field && field.getUint32(0);
        if (!field || (kind !== 1 && kind !== 2)) continue;
        const value = new TextDecoder(kind === 1 ? 'utf-8' : 'utf-16be')
          .decode(bytes(field, 8)).split('\0')[0]?.trim();
        if (!value) continue;
        if (tag.type === '©alb') tags.album ??= value;
        // The track artist takes precedence over the album artist.
        else if (tag.type === '©ART') tags.artist = value;
        else tags.artist ??= value;
      }
    }
  }
}

async function readUserMetadata(reader: AudioReader, meta: Atom, tags: AudioMetadata) {
  if (meta.end - meta.start < 4) return;
  for await (const box of atoms(reader, meta.start + 4, meta.end)) {
    if (box.type === 'ilst') await readIlst(reader, box.start, box.end, tags);
  }
}

async function readMovie(reader: AudioReader, movie: Atom): Promise<AudioMetadata> {
  const tags: AudioMetadata = {};
  for await (const box of atoms(reader, movie.start, movie.end)) {
    if (box.type === 'mvhd' && box.end - box.start >= 100) {
      const view = await reader.read(box.start, Math.min(112, box.end - box.start));
      if (view?.getUint8(0) === 0 && view.getUint32(16) !== 0xffffffff) {
        tags.runtimeTicks = ticks(view.getUint32(16), view.getUint32(12));
      } else if (view?.getUint8(0) === 1 && view.byteLength >= 112) {
        const duration = view.getBigUint64(24);
        if (duration <= Number.MAX_SAFE_INTEGER) tags.runtimeTicks = ticks(Number(duration), view.getUint32(20));
      }
    } else if (box.type === 'meta') {
      await readUserMetadata(reader, box, tags);
    } else if (box.type === 'udta') {
      for await (const child of atoms(reader, box.start, box.end)) {
        if (child.type === 'meta') await readUserMetadata(reader, child, tags);
      }
    }
  }
  return tags;
}

export async function readM4a(reader: AudioReader): Promise<AudioMetadata> {
  let movie: Atom | undefined;
  let hasMedia = false;
  for await (const box of atoms(reader, 0, reader.size)) {
    if (box.type === 'moov') movie ??= box;
    if (box.type === 'mdat' && box.end > box.start) hasMedia = true;
    if (movie && hasMedia) return readMovie(reader, movie);
  }
  return {};
}
