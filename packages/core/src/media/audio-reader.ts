import type { EmbeddedCover } from '../schema';

const WINDOW_BYTES = 8192;
const MAX_PROBE_BYTES = 256 * 1024;
const MAX_PROBE_READS = 32;
export const MAX_COVER_BYTES = 2 * 1024 * 1024;

export class AudioReader {
  private window?: { offset: number; view: DataView };
  private bytesRead = 0;
  private reads = 0;
  unavailable = false;

  constructor(
    readonly size: number,
    private readonly readRange: (offset: number, length: number) => Promise<Uint8Array | null>,
  ) {}

  async read(offset: number, length: number): Promise<DataView | null> {
    if (offset < 0 || length <= 0 || offset + length > this.size) return null;
    const cached = this.window;
    if (cached && offset >= cached.offset && offset + length <= cached.offset + cached.view.byteLength) {
      return new DataView(cached.view.buffer, cached.view.byteOffset + offset - cached.offset, length);
    }

    const available = MAX_PROBE_BYTES - this.bytesRead;
    const remaining = this.size - offset;
    const count = Math.min(Math.max(length, WINDOW_BYTES), remaining - (offset === 0 ? 1 : 0), available);
    if (count < length || this.reads >= MAX_PROBE_READS) return null;
    this.reads++;
    this.bytesRead += count;
    const buffer = await this.readRange(offset, count).catch(() => null);
    if (!buffer || buffer.byteLength !== count) {
      this.unavailable = true;
      return null;
    }
    this.window = { offset, view: new DataView(buffer.buffer, buffer.byteOffset, count) };
    return new DataView(buffer.buffer, buffer.byteOffset, length);
  }
}

export interface AudioMetadata {
  artist?: string;
  album?: string;
  discNumber?: number;
  trackNumber?: number;
  runtimeTicks?: number;
  cover?: EmbeddedCover;
}

export function bytes(view: DataView, start = 0, end = view.byteLength): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset + start, end - start);
}

export function fourCC(view: DataView, offset: number): string {
  return String.fromCharCode(...bytes(view, offset, offset + 4));
}

export function uint24(view: DataView, offset: number): number {
  return view.getUint8(offset) * 65536 + view.getUint16(offset + 1);
}

export function tagNumber(value: string): number | undefined {
  const number = Number(value.match(/^\s*(\d+)(?:\s*\/\s*\d+)?\s*$/)?.[1]);
  return Number.isSafeInteger(number) && number > 0 && number <= 65535 ? number : undefined;
}

export function ticks(duration: number, timescale: number): number | undefined {
  const value = Math.round(duration / timescale * 10_000_000);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function coverType(data: Uint8Array): EmbeddedCover['contentType'] | undefined {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, i) => data[i] === byte)) {
    return 'image/png';
  }
}

export async function readCover(
  reader: AudioReader, offset: number, length: number,
): Promise<EmbeddedCover | undefined> {
  if (length < 8 || length > MAX_COVER_BYTES || offset + length > reader.size) return;
  const header = await reader.read(offset, 8);
  const contentType = header && coverType(bytes(header));
  if (contentType) return { offset, length, contentType };
}
