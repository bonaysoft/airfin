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

export interface StorageProvider {
  readonly storageId: string;
  listChanges(
    cursor?: string | null,
    rootFolderIds?: string | string[],
  ): Promise<StorageChangesResult>;
  resolveByPath(path: string, rootFolderId?: string): Promise<StorageFile | null>;
  getRedirectUrl(remoteId: string): Promise<string>;
  readSmallFile(remoteId: string): Promise<string>;
}
