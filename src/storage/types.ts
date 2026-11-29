export interface StorageFile {
  remoteId: string;
  name: string;
  path: string;
  size: number;
  mimeType?: string;
  parentId?: string;
  rootFolderId?: string;
  modifiedTime?: string;
  isFolder?: boolean;
}

export interface StorageChange {
  type: 'upsert' | 'delete';
  remoteId: string;
  file?: StorageFile;
}

export interface StorageChangesResult {
  changes: StorageChange[];
  nextCursor: string;
  hasMore: boolean;
}

export type PlayTarget =
  | { mode: 'redirect'; url: string }
  | { mode: 'proxy'; url: string; headers?: Record<string, string> };

export interface StorageFolder {
  id: string;
  name: string;
  isSharedDrive?: boolean;
}

export interface StorageTestResult {
  ok: boolean;
  account?: string;
  error?: string;
}

export interface StorageProvider {
  readonly storageId: string;
  listChanges(
    cursor?: string | null,
    rootFolderIds?: string | string[],
  ): Promise<StorageChangesResult>;
  resolveByPath(path: string, rootFolderId?: string): Promise<StorageFile | null>;
  getRedirectUrl(remoteId: string): Promise<string>;
  getPlayTarget?(remoteId: string): Promise<PlayTarget>;
  readSmallFile(remoteId: string): Promise<string>;
  listFolders?(parentId?: string): Promise<StorageFolder[]>;
  testConnection?(): Promise<StorageTestResult>;
}
