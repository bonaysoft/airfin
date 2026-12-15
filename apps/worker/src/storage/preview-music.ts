import manifest from '../../fixtures/preview-music/manifest.json';
import { readHttpRange } from './http-range';
import type { PlayTarget, StorageChangesResult, StorageFile, StorageProvider } from './types';

const files = new Map(manifest.tracks.map((track): [string, StorageFile] => [track.name, {
  ...track,
  remoteId: track.name,
  path: track.name,
  rootFolderId: 'root',
  modifiedTime: manifest.modifiedTime,
}]));

export class PreviewMusicStorage implements StorageProvider {
  readonly storageId = 'preview-music';

  constructor(
    private readonly origin: string,
    private readonly fetchFn: typeof fetch = (...args) => globalThis.fetch(...args),
  ) {}

  async listChanges(cursor?: string | null, roots: string | string[] = 'root'): Promise<StorageChangesResult> {
    const scanRoot = [roots].flat().includes('root');
    return {
      changes: scanRoot && cursor !== manifest.version
        ? Array.from(files.values(), (file) => ({ type: 'upsert', remoteId: file.remoteId, file }))
        : [],
      nextCursor: manifest.version,
      hasMore: false,
    };
  }

  async resolveByPath(path: string, root = 'root'): Promise<StorageFile | null> {
    return root === 'root' ? files.get(path) ?? null : null;
  }

  async getPlayTarget(remoteId: string): Promise<PlayTarget> {
    return { mode: 'proxy', url: this.objectUrl(remoteId) };
  }

  async readRange(remoteId: string, offset: number, length: number): Promise<Uint8Array | null> {
    return readHttpRange(this.fetchFn, this.objectUrl(remoteId), offset, length);
  }

  async readSmallFile(): Promise<string> {
    throw new Error('Preview music storage has no sidecar files');
  }

  private objectUrl(remoteId: string): string {
    if (!files.has(remoteId)) throw new Error(`Unknown preview track: ${remoteId}`);
    return new URL(`${manifest.version}-${remoteId}`, this.origin).href;
  }
}
