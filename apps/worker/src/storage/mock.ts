import type {
  PlayTarget,
  StorageChange,
  StorageChangesResult,
  StorageFile,
  StorageFolder,
  StorageProvider,
  StorageTestResult,
} from './types';

export interface MockFileEntry {
  remoteId: string;
  path: string;
  size: number;
  mimeType?: string;
  content?: string;
  // Where the file plays from. Without it the file gets a placeholder address that no
  // player can open.
  url?: string;
  modifiedTime: string;
}

interface MockChangeLogEntry {
  seq: number;
  type: 'upsert' | 'delete';
  remoteId: string;
  path: string;
  file?: MockFileEntry;
}

interface MockStorageState {
  version: number;
  files: Record<string, MockFileEntry>; // keyed by remoteId
  changelog: MockChangeLogEntry[];
}

function normalizePath(p: string): string {
  return p.replace(/^\/+|\/+$/g, '');
}

function baseName(p: string): string {
  const parts = normalizePath(p).split('/');
  return parts[parts.length - 1] ?? p;
}

function matchesRoot(filePath: string, rootFolderId?: string): string | null {
  const normFile = normalizePath(filePath);
  if (!rootFolderId || rootFolderId === 'root' || rootFolderId === '/') {
    return normFile;
  }
  const normRoot = normalizePath(rootFolderId);
  if (normFile === normRoot) return null;
  if (normFile.startsWith(`${normRoot}/`)) {
    return normFile.slice(normRoot.length + 1);
  }
  return null;
}

function matchAnyRoot(
  filePath: string,
  roots: string[],
): { rootFolderId: string; relativePath: string } | null {
  // Prefer specific non-root prefixes first
  for (const r of roots) {
    if (!r || r === 'root' || r === '/') continue;
    const rel = matchesRoot(filePath, r);
    if (rel !== null) return { rootFolderId: r, relativePath: rel };
  }
  const wildcard = roots.find((r) => !r || r === 'root' || r === '/');
  if (wildcard !== undefined) {
    const rel = matchesRoot(filePath, wildcard);
    if (rel !== null) return { rootFolderId: wildcard || 'root', relativePath: rel };
  }
  return null;
}

export class MockStorageProvider implements StorageProvider {
  public readonly storageId: string;
  private readonly kv?: KVNamespace;
  private memoryState: MockStorageState = { version: 0, files: {}, changelog: [] };

  constructor(storageId: string, kv?: KVNamespace) {
    this.storageId = storageId;
    this.kv = kv;
  }

  private get kvKey(): string {
    return `mock:storage:${this.storageId}`;
  }

  private async loadState(): Promise<MockStorageState> {
    if (this.kv) {
      const raw = await this.kv.get(this.kvKey);
      if (raw) {
        return JSON.parse(raw) as MockStorageState;
      }
      return { version: 0, files: {}, changelog: [] };
    }
    return this.memoryState;
  }

  private async saveState(state: MockStorageState): Promise<void> {
    // Keep last 2000 changelog entries
    if (state.changelog.length > 2000) {
      state.changelog = state.changelog.slice(-2000);
    }
    if (this.kv) {
      await this.kv.put(this.kvKey, JSON.stringify(state));
    } else {
      this.memoryState = state;
    }
  }

  public async upsertFile(input: {
    remoteId: string;
    path: string;
    size?: number;
    mimeType?: string;
    content?: string;
    url?: string;
  }): Promise<MockFileEntry> {
    const state = await this.loadState();
    const normPath = normalizePath(input.path);
    const entry: MockFileEntry = {
      remoteId: input.remoteId,
      path: normPath,
      size: input.size ?? (input.content ? new TextEncoder().encode(input.content).byteLength : 1024 * 1024 * 500),
      mimeType: input.mimeType,
      content: input.content,
      url: input.url,
      modifiedTime: new Date().toISOString(),
    };
    state.version += 1;
    state.files[input.remoteId] = entry;
    state.changelog.push({
      seq: state.version,
      type: 'upsert',
      remoteId: input.remoteId,
      path: normPath,
      file: entry,
    });
    await this.saveState(state);
    return entry;
  }

  public async deleteFile(remoteIdOrPath: string): Promise<boolean> {
    const state = await this.loadState();
    let target = state.files[remoteIdOrPath];
    if (!target) {
      const norm = normalizePath(remoteIdOrPath);
      target = Object.values(state.files).find((f) => f.path === norm);
    }
    if (!target) return false;

    delete state.files[target.remoteId];
    state.version += 1;
    state.changelog.push({
      seq: state.version,
      type: 'delete',
      remoteId: target.remoteId,
      path: target.path,
    });
    await this.saveState(state);
    return true;
  }

  public async listAllFiles(): Promise<MockFileEntry[]> {
    const state = await this.loadState();
    return Object.values(state.files);
  }

  public async listChanges(
    cursor?: string | null,
    rootFolderIds: string | string[] = 'root',
  ): Promise<StorageChangesResult> {
    const state = await this.loadState();
    const roots = Array.isArray(rootFolderIds)
      ? rootFolderIds.length > 0
        ? Array.from(new Set(rootFolderIds))
        : ['root']
      : [rootFolderIds || 'root'];

    if (!cursor) {
      const changes: StorageChange[] = [];
      for (const entry of Object.values(state.files)) {
        const matched = matchAnyRoot(entry.path, roots);
        if (!matched) continue;
        changes.push({
          type: 'upsert',
          remoteId: entry.remoteId,
          file: {
            remoteId: entry.remoteId,
            name: baseName(matched.relativePath),
            path: matched.relativePath,
            size: entry.size,
            mimeType: entry.mimeType,
            rootFolderId: matched.rootFolderId,
            modifiedTime: entry.modifiedTime,
            isFolder: false,
          },
        });
      }
      return {
        changes,
        nextCursor: String(state.version),
        hasMore: false,
      };
    }

    const since = Number(cursor) || 0;
    const changes: StorageChange[] = [];
    for (const log of state.changelog) {
      if (log.seq <= since) continue;
      const matched = matchAnyRoot(log.path, roots);
      if (!matched) continue;

      if (log.type === 'delete') {
        changes.push({ type: 'delete', remoteId: log.remoteId });
      } else if (log.file) {
        changes.push({
          type: 'upsert',
          remoteId: log.remoteId,
          file: {
            remoteId: log.file.remoteId,
            name: baseName(matched.relativePath),
            path: matched.relativePath,
            size: log.file.size,
            mimeType: log.file.mimeType,
            rootFolderId: matched.rootFolderId,
            modifiedTime: log.file.modifiedTime,
            isFolder: false,
          },
        });
      }
    }

    return {
      changes,
      nextCursor: String(state.version),
      hasMore: false,
    };
  }

  public async resolveByPath(path: string, rootFolderId?: string): Promise<StorageFile | null> {
    const state = await this.loadState();
    const normQuery = normalizePath(path);
    const fullQuery =
      rootFolderId && rootFolderId !== 'root' && rootFolderId !== '/'
        ? `${normalizePath(rootFolderId)}/${normQuery}`
        : normQuery;

    const entry = Object.values(state.files).find(
      (f) => f.path === normQuery || f.path === fullQuery,
    );
    if (!entry) return null;

    const relPath = matchesRoot(entry.path, rootFolderId) ?? entry.path;
    return {
      remoteId: entry.remoteId,
      name: baseName(relPath),
      path: relPath,
      size: entry.size,
      mimeType: entry.mimeType,
      modifiedTime: entry.modifiedTime,
      isFolder: false,
    };
  }

  public async getRedirectUrl(remoteId: string): Promise<string> {
    const state = await this.loadState();
    const entry = state.files[remoteId];
    if (!entry) {
      throw new Error(`Mock file not found: ${remoteId}`);
    }
    if (entry.url) return entry.url;
    return `https://mock-drive.airfin.local/v3/files/${encodeURIComponent(remoteId)}?alt=media&access_token=mock-direct-token`;
  }

  public async getPlayTarget(remoteId: string): Promise<PlayTarget> {
    return { mode: 'redirect', url: await this.getRedirectUrl(remoteId) };
  }

  public async readSmallFile(remoteId: string): Promise<string> {
    const state = await this.loadState();
    const entry = state.files[remoteId];
    if (!entry) {
      throw new Error(`Mock file not found: ${remoteId}`);
    }
    return entry.content ?? '';
  }

  public async testConnection(): Promise<StorageTestResult> {
    return { ok: true, account: `mock:${this.storageId}` };
  }

  public async listFolders(parentId?: string): Promise<StorageFolder[]> {
    const state = await this.loadState();
    const prefix =
      !parentId || parentId === '__roots__' || parentId === 'root' ? '' : `${normalizePath(parentId)}/`;
    const folderSet = new Set<string>();

    for (const f of Object.values(state.files)) {
      if (prefix && !f.path.startsWith(prefix)) continue;
      const rest = prefix ? f.path.slice(prefix.length) : f.path;
      const slash = rest.indexOf('/');
      if (slash > 0) {
        const childName = rest.slice(0, slash);
        folderSet.add(childName);
      }
    }

    return Array.from(folderSet)
      .sort()
      .map((name) => ({
        id: prefix ? `${prefix}${name}` : name,
        name,
      }));
  }
}
