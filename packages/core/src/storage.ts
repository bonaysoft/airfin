export type PlayTarget =
  | { mode: 'redirect'; url: string }
  | { mode: 'proxy'; url: string; headers?: Record<string, string> };

// What the core needs from a storage backend: where a file plays from, and the text of a
// small file such as an external subtitle.
export interface StorageProvider {
  readonly storageId: string;
  getPlayTarget(remoteId: string): Promise<PlayTarget>;
  readSmallFile(remoteId: string): Promise<string>;
}

export interface StorageRegistry {
  get(storageId: string): StorageProvider | undefined;
}
