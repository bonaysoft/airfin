export interface MediaUpsertHint {
  tmdbId?: number;
  runtimeTicks?: number;
  mediaType?: 'movie' | 'episode';
  title?: string;
  overview?: string;
  posterPath?: string;
  backdropPath?: string;
}

export interface MediaUpsertEvent {
  type: 'media.upsert';
  storageId: string;
  libraryId?: string;
  path?: string;
  remoteId?: string;
  size?: number;
  hint?: MediaUpsertHint;
}

export interface MediaDeleteEvent {
  type: 'media.delete';
  storageId: string;
  libraryId?: string;
  path?: string;
  remoteId?: string;
}

export interface StorageSyncEvent {
  type: 'storage.sync';
  storageId?: string;
  libraryId?: string;
  fullResync?: boolean;
}

export type AirfinEvent = MediaUpsertEvent | MediaDeleteEvent | StorageSyncEvent;

export interface SyncResult {
  storageId: string;
  cursor: string | null;
  added: number;
  updated: number;
  deleted: number;
  errors: string[];
}
