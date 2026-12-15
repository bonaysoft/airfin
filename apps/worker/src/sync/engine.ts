import {
  classifyFile,
  getBaseName,
  type MediaCatalog,
  type PluginRegistry,
  type TmdbClient,
} from '@tftt/airfin-core';
import { and, eq, isNull } from 'drizzle-orm';
import {
  libraries,
  mediaFiles,
  syncState,
  type AppDatabase,
  type LibraryRow,
} from '../db';
import type { StorageRegistry } from '../storage/registry';
import type { StorageFile } from '../storage/types';
import type { AirfinEvent, MediaDeleteEvent, MediaUpsertEvent, SyncResult } from './events';

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function rootFolderOf(library: LibraryRow): string {
  return library.rootFolderId || 'root';
}

// Scans the configured storages for changes and writes them into the Jellyfin catalog.
export class SyncEngine {
  constructor(
    private readonly db: AppDatabase,
    private readonly storageRegistry: StorageRegistry,
    private readonly catalog: MediaCatalog,
    private readonly tmdb: TmdbClient,
    private readonly plugins: PluginRegistry,
  ) {}

  public async handleEvent(event: AirfinEvent): Promise<{
    handled: string;
    added: number;
    updated: number;
    deleted: number;
    results?: SyncResult[];
  }> {
    switch (event.type) {
      case 'media.upsert':
        return this.handleUpsert(event);
      case 'media.delete':
        return this.handleDelete(event);
      case 'storage.sync': {
        const results = await this.syncStorages({
          storageId: event.storageId,
          libraryId: event.libraryId,
          fullResync: event.fullResync,
        });
        return {
          handled: 'storage.sync',
          added: results.reduce((s, r) => s + r.added, 0),
          updated: results.reduce((s, r) => s + r.updated, 0),
          deleted: results.reduce((s, r) => s + r.deleted, 0),
          results,
        };
      }
    }
  }

  private async handleUpsert(event: MediaUpsertEvent): Promise<{
    handled: string;
    added: number;
    updated: number;
    deleted: number;
  }> {
    const libs = await this.db
      .select()
      .from(libraries)
      .where(
        and(
          event.libraryId
            ? eq(libraries.id, event.libraryId)
            : eq(libraries.storageId, event.storageId),
          isNull(libraries.deletedAt),
        ),
      );

    if (libs.length === 0) {
      return { handled: 'media.upsert', added: 0, updated: 0, deleted: 0 };
    }

    const provider = this.storageRegistry.get(event.storageId);
    let resolvedFile: StorageFile | null = null;
    let targetLibrary: LibraryRow | undefined;

    if (event.path) {
      const matched = this.matchLibraryForPath(libs, event.path);
      targetLibrary = matched?.library ?? libs[0];
      const relPath = matched?.relativePath ?? normalizePath(event.path);

      if (provider && !event.remoteId) {
        resolvedFile = await provider.resolveByPath(relPath, rootFolderOf(targetLibrary!));
      }
      if (!resolvedFile) {
        resolvedFile = {
          remoteId: event.remoteId ?? `path:${normalizePath(event.path)}`,
          name: getBaseName(relPath),
          path: relPath,
          size: event.size ?? 0,
        };
      }
    } else if (event.remoteId) {
      // Try finding existing file record to keep its path
      const existing = await this.db
        .select()
        .from(mediaFiles)
        .where(
          and(
            eq(mediaFiles.storageId, event.storageId),
            eq(mediaFiles.remoteId, event.remoteId),
            isNull(mediaFiles.deletedAt),
          ),
        )
        .limit(1);
      if (existing[0]) {
        targetLibrary = libs[0];
        resolvedFile = {
          remoteId: existing[0].remoteId,
          name: existing[0].fileName,
          path: existing[0].remotePath,
          size: event.size ?? existing[0].size,
        };
      }
    }

    if (!resolvedFile || !targetLibrary) {
      return { handled: 'media.upsert', added: 0, updated: 0, deleted: 0 };
    }

    const outcome = await this.catalog.upsertFile(targetLibrary, resolvedFile, event.hint);
    if (outcome !== 'ignored') {
      await this.plugins.dispatchSyncCompleted(this.db, this.tmdb, {
        added: outcome === 'added' ? 1 : 0,
        updated: outcome === 'updated' ? 1 : 0,
        deleted: 0,
      });
    }
    return {
      handled: 'media.upsert',
      added: outcome === 'added' ? 1 : 0,
      updated: outcome === 'updated' ? 1 : 0,
      deleted: 0,
    };
  }

  private async handleDelete(event: MediaDeleteEvent): Promise<{
    handled: string;
    added: number;
    updated: number;
    deleted: number;
  }> {
    const deleted = await this.catalog.removeFile(event.storageId, {
      remoteId: event.remoteId,
      path: event.path ? normalizePath(event.path) : undefined,
    });
    if (deleted > 0) {
      await this.plugins.dispatchSyncCompleted(this.db, this.tmdb, {
        added: 0,
        updated: 0,
        deleted,
      });
    }
    return { handled: 'media.delete', added: 0, updated: 0, deleted };
  }

  public async syncStorages(options?: {
    storageId?: string;
    libraryId?: string;
    fullResync?: boolean;
  }): Promise<SyncResult[]> {
    // Always sync all libraries sharing a storageId together so the shared storage cursor
    // never skips sibling libraries or treats sibling library files as out-of-scope.
    let targetStorageIds: string[] | null = null;
    if (options?.libraryId) {
      const [lib] = await this.db
        .select()
        .from(libraries)
        .where(and(eq(libraries.id, options.libraryId), isNull(libraries.deletedAt)))
        .limit(1);
      if (!lib?.storageId) return [];
      targetStorageIds = [lib.storageId];
    } else if (options?.storageId) {
      targetStorageIds = [options.storageId];
    }

    const allLibs = await this.db
      .select()
      .from(libraries)
      .where(
        and(
          targetStorageIds ? eq(libraries.storageId, targetStorageIds[0]!) : undefined,
          isNull(libraries.deletedAt),
        ),
      );

    const byStorage = new Map<string, LibraryRow[]>();
    for (const lib of allLibs) {
      if (!lib.storageId) continue;
      const list = byStorage.get(lib.storageId) ?? [];
      list.push(lib);
      byStorage.set(lib.storageId, list);
    }

    const results: SyncResult[] = [];
    for (const [storageId, libs] of byStorage.entries()) {
      results.push(await this.syncOneStorage(storageId, libs, Boolean(options?.fullResync)));
    }
    if (results.length > 0) {
      await this.plugins.dispatchSyncCompleted(this.db, this.tmdb, {
        added: results.reduce((s, r) => s + r.added, 0),
        updated: results.reduce((s, r) => s + r.updated, 0),
        deleted: results.reduce((s, r) => s + r.deleted, 0),
      });
    }
    return results;
  }

  private async syncOneStorage(
    storageId: string,
    libs: LibraryRow[],
    fullResync: boolean,
  ): Promise<SyncResult> {
    const now = new Date().toISOString();
    const result: SyncResult = {
      storageId,
      cursor: null,
      added: 0,
      updated: 0,
      deleted: 0,
      errors: [],
    };

    const provider = this.storageRegistry.get(storageId);
    if (!provider) {
      const msg = `Storage provider '${storageId}' is not configured`;
      result.errors.push(msg);
      await this.upsertSyncState(storageId, {
        status: 'error',
        lastError: msg,
        updatedAt: now,
      });
      return result;
    }

    const [existingState] = await this.db
      .select()
      .from(syncState)
      .where(eq(syncState.storageId, storageId))
      .limit(1);

    // Concurrency guard: skip if another sync for this storage is already running (< 5 min old)
    if (existingState?.status === 'syncing') {
      const elapsedMs = Date.now() - Date.parse(existingState.updatedAt);
      if (Number.isFinite(elapsedMs) && elapsedMs < 5 * 60_000) {
        result.cursor = existingState.cursor;
        result.errors.push('Sync already in progress for this storage; skipped concurrent run');
        return result;
      }
    }

    let cursor = fullResync ? null : (existingState?.cursor ?? null);

    await this.upsertSyncState(storageId, {
      cursor,
      status: 'syncing',
      lastError: null,
      updatedAt: now,
    });

    try {
      const rootFolderIds = Array.from(new Set(libs.map(rootFolderOf)));
      let hasMore = true;
      let pages = 0;

      while (hasMore && pages < 50) {
        const batch = await provider.listChanges(cursor, rootFolderIds);
        pages++;

        // Process media before subtitles so subtitles can immediately link to new videos
        const deletes = batch.changes.filter((c) => c.type === 'delete');
        const upserts = batch.changes.filter((c) => c.type === 'upsert' && c.file);
        const mediaUpserts = upserts.filter((c) => classifyFile(c.file!.path) !== 'subtitle');
        const subUpserts = upserts.filter((c) => classifyFile(c.file!.path) === 'subtitle');

        for (const ch of deletes) {
          const count = await this.catalog.removeFile(storageId, { remoteId: ch.remoteId });
          result.deleted += count;
        }

        for (const ch of [...mediaUpserts, ...subUpserts]) {
          const file = ch.file!;
          let targetLib: LibraryRow | undefined;
          let adjustedFile = file;

          if (file.rootFolderId) {
            targetLib = libs.find((l) => rootFolderOf(l) === file.rootFolderId);
          }
          if (!targetLib && libs.length === 1) {
            targetLib = libs[0];
          }
          if (!targetLib) {
            const matched = this.matchLibraryForPath(libs, file.path);
            if (!matched) continue;
            targetLib = matched.library;
            adjustedFile = { ...file, path: matched.relativePath };
          }

          if (!targetLib) continue;
          try {
            const outcome = await this.catalog.upsertFile(targetLib, adjustedFile);
            if (outcome === 'added') result.added++;
            else if (outcome === 'updated') result.updated++;
          } catch (err) {
            result.errors.push(`${file.path}: ${(err as Error).message}`);
          }
        }

        cursor = batch.nextCursor;
        hasMore = batch.hasMore;
      }

      result.cursor = cursor;
      if (provider.readRange && existingState?.cursor && !fullResync) {
        let after: string | undefined;
        do {
          const backfill = await this.catalog.backfillAudioRuntimes(storageId, after);
          result.updated += backfill.updated;
          after = backfill.next;
        } while (after);
      }
      const doneAt = new Date().toISOString();
      await this.upsertSyncState(storageId, {
        cursor,
        status: result.errors.length > 0 ? 'error' : 'idle',
        lastSyncedAt: doneAt,
        lastError: result.errors.length > 0 ? result.errors.join('; ') : null,
        itemsAdded: result.added,
        itemsUpdated: result.updated,
        itemsDeleted: result.deleted,
        updatedAt: doneAt,
      });
    } catch (err) {
      const msg = (err as Error).message;
      result.errors.push(msg);
      await this.upsertSyncState(storageId, {
        cursor,
        status: 'error',
        lastError: msg,
        updatedAt: new Date().toISOString(),
      });
    }

    return result;
  }

  private matchLibraryForPath(
    libs: LibraryRow[],
    rawPath: string,
  ): { library: LibraryRow; relativePath: string } | null {
    const norm = normalizePath(rawPath);
    // Prefer libraries with specific rootFolderId prefix first
    const specific = libs.filter((l) => rootFolderOf(l) !== 'root' && rootFolderOf(l) !== '/');
    for (const lib of specific) {
      const root = normalizePath(rootFolderOf(lib));
      if (norm.startsWith(`${root}/`)) {
        return { library: lib, relativePath: norm.slice(root.length + 1) };
      }
    }
    const rootLib = libs.find((l) => rootFolderOf(l) === 'root' || rootFolderOf(l) === '/');
    if (rootLib) {
      return { library: rootLib, relativePath: norm };
    }
    return null;
  }

  private async upsertSyncState(
    storageId: string,
    patch: Partial<typeof syncState.$inferInsert> & { updatedAt: string },
  ): Promise<void> {
    const [existing] = await this.db
      .select()
      .from(syncState)
      .where(eq(syncState.storageId, storageId))
      .limit(1);

    if (existing) {
      await this.db.update(syncState).set(patch).where(eq(syncState.storageId, storageId));
    } else {
      await this.db.insert(syncState).values({
        storageId,
        cursor: patch.cursor ?? null,
        status: patch.status ?? 'idle',
        lastSyncedAt: patch.lastSyncedAt ?? null,
        lastError: patch.lastError ?? null,
        itemsAdded: patch.itemsAdded ?? 0,
        itemsUpdated: patch.itemsUpdated ?? 0,
        itemsDeleted: patch.itemsDeleted ?? 0,
        updatedAt: patch.updatedAt,
      });
    }
  }
}
