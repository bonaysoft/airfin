export type PlayTarget =
  | { mode: 'redirect'; url: string }
  | { mode: 'proxy'; url: string; headers?: Record<string, string> };

// What the core needs from a storage backend: where a file plays from, and the text of a
// small file such as an external subtitle.
export interface StorageProvider {
  readonly storageId: string;
  getPlayTarget(remoteId: string): Promise<PlayTarget>;
  readSmallFile(remoteId: string): Promise<string>;
  // Returns exactly this byte range, or null when the range is unavailable. The provider
  // must stop if its backend ignores the range, without buffering the whole object.
  readRange?(remoteId: string, offset: number, length: number): Promise<Uint8Array | null>;
}

export interface StorageRegistry {
  get(storageId: string): StorageProvider | undefined;
}
