import type { StorageProvider as JellyfinStorageProvider } from '@bonaysoft/airfin-core';

export type { PlayTarget } from '@bonaysoft/airfin-core';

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

// A storage backend the standalone server scans for media, on top of what the Jellyfin core
// needs to play from it.
export interface StorageProvider extends JellyfinStorageProvider {
  listChanges(
    cursor?: string | null,
    rootFolderIds?: string | string[],
  ): Promise<StorageChangesResult>;
  resolveByPath(path: string, rootFolderId?: string): Promise<StorageFile | null>;
  listFolders?(parentId?: string): Promise<StorageFolder[]>;
  testConnection?(): Promise<StorageTestResult>;
}
