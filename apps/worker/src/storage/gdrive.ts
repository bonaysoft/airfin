import { base64UrlEncode, pemToArrayBuffer } from '../utils/crypto';
import type {
  PlayTarget,
  StorageChange,
  StorageChangesResult,
  StorageFile,
  StorageFolder,
  StorageProvider,
  StorageTestResult,
} from './types';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const TOKEN_CACHE_TTL_SECONDS = 3000; // 50 minutes
const MAX_SMALL_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export interface GoogleDriveAuthConfig {
  // Service Account credentials
  serviceAccountEmail?: string;
  privateKey?: string;
  // OAuth2 refresh_token credentials
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
}

interface DriveApiFile {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  parents?: string[];
  trashed?: boolean;
  modifiedTime?: string;
}

interface DriveFilesListResponse {
  nextPageToken?: string;
  files?: DriveApiFile[];
}

interface DriveChangesListResponse {
  nextPageToken?: string;
  newStartPageToken?: string;
  changes?: Array<{
    fileId: string;
    removed?: boolean;
    file?: DriveApiFile;
  }>;
}

export async function signServiceAccountJwt(
  serviceAccountEmail: string,
  privateKeyPem: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: serviceAccountEmail,
    scope: DRIVE_READONLY_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  };

  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload),
  )}`;

  const keyData = pemToArrayBuffer(privateKeyPem);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput),
  );

  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export class GoogleDriveProvider implements StorageProvider {
  public readonly storageId: string;
  private readonly auth: GoogleDriveAuthConfig;
  private readonly kv?: KVNamespace;
  private readonly fetchFn: typeof fetch;
  private memoryToken: { token: string; expiresAt: number } | null = null;

  constructor(
    storageId: string,
    auth: GoogleDriveAuthConfig,
    options?: { kv?: KVNamespace; fetchFn?: typeof fetch },
  ) {
    this.storageId = storageId;
    this.auth = auth;
    this.kv = options?.kv;
    this.fetchFn = options?.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  private get tokenCacheKey(): string {
    return `gdrive:token:${this.storageId}`;
  }

  public async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.memoryToken && this.memoryToken.expiresAt > now) {
      return this.memoryToken.token;
    }

    if (this.kv) {
      const cached = await this.kv.get(this.tokenCacheKey);
      if (cached) {
        this.memoryToken = { token: cached, expiresAt: now + 60_000 };
        return cached;
      }
    }

    let body: URLSearchParams;
    if (this.auth.serviceAccountEmail && this.auth.privateKey) {
      const assertion = await signServiceAccountJwt(
        this.auth.serviceAccountEmail,
        this.auth.privateKey,
      );
      body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      });
    } else if (this.auth.clientId && this.auth.clientSecret && this.auth.refreshToken) {
      body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.auth.clientId,
        client_secret: this.auth.clientSecret,
        refresh_token: this.auth.refreshToken,
      });
    } else {
      throw new Error(
        `GoogleDriveProvider(${this.storageId}): missing Service Account or OAuth2 credentials`,
      );
    }

    const res = await this.fetchFn(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google OAuth token exchange failed (${res.status}): ${errText}`);
    }

    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new Error('Google OAuth response did not include access_token');
    }

    const ttl = Math.min(TOKEN_CACHE_TTL_SECONDS, Math.max(60, (data.expires_in ?? 3600) - 300));
    this.memoryToken = { token: data.access_token, expiresAt: now + ttl * 1000 };

    if (this.kv) {
      await this.kv.put(this.tokenCacheKey, data.access_token, { expirationTtl: ttl });
    }

    return data.access_token;
  }

  private async driveGet<T>(pathAndQuery: string): Promise<T> {
    const token = await this.getAccessToken();
    const res = await this.fetchFn(`${DRIVE_API_BASE}${pathAndQuery}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google Drive API error (${res.status}) on ${pathAndQuery}: ${text}`);
    }
    return (await res.json()) as T;
  }

  public async listChanges(
    cursor?: string | null,
    rootFolderIds: string | string[] = 'root',
  ): Promise<StorageChangesResult> {
    const roots = Array.isArray(rootFolderIds)
      ? rootFolderIds.length > 0
        ? Array.from(new Set(rootFolderIds))
        : ['root']
      : [rootFolderIds || 'root'];

    if (!cursor) {
      return this.initialScan(roots);
    }
    return this.incrementalChanges(cursor, roots);
  }

  private async initialScan(rootFolderIds: string[]): Promise<StorageChangesResult> {
    const startTokenData = await this.driveGet<{ startPageToken: string }>(
      '/changes/startPageToken?supportsAllDrives=true',
    );

    const changes: StorageChange[] = [];

    for (const rootFolderId of rootFolderIds) {
      const queue: Array<{ folderId: string; prefix: string }> = [
        { folderId: rootFolderId, prefix: '' },
      ];
      const visited = new Set<string>([rootFolderId]);

      while (queue.length > 0) {
        const current = queue.shift()!;
        let pageToken: string | undefined;

        do {
          const q = encodeURIComponent(`'${current.folderId}' in parents and trashed = false`);
          const fields = encodeURIComponent(
            'nextPageToken,files(id,name,mimeType,size,parents,modifiedTime)',
          );
          const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
          const data = await this.driveGet<DriveFilesListResponse>(
            `/files?q=${q}&fields=${fields}&pageSize=1000&corpora=allDrives&supportsAllDrives=true&includeItemsFromAllDrives=true${pageParam}`,
          );

          for (const f of data.files ?? []) {
            const relPath = current.prefix ? `${current.prefix}/${f.name}` : f.name;
            if (f.mimeType === FOLDER_MIME_TYPE) {
              if (!visited.has(f.id)) {
                visited.add(f.id);
                queue.push({ folderId: f.id, prefix: relPath });
              }
            } else {
              changes.push({
                type: 'upsert',
                remoteId: f.id,
                file: {
                  remoteId: f.id,
                  name: f.name,
                  path: relPath,
                  size: f.size ? Number(f.size) : 0,
                  mimeType: f.mimeType,
                  parentId: f.parents?.[0],
                  rootFolderId,
                  modifiedTime: f.modifiedTime,
                  isFolder: false,
                },
              });
            }
          }
          pageToken = data.nextPageToken;
        } while (pageToken);
      }
    }

    return {
      changes,
      nextCursor: startTokenData.startPageToken,
      hasMore: false,
    };
  }

  private async incrementalChanges(
    cursor: string,
    rootFolderIds: string[],
  ): Promise<StorageChangesResult> {
    const fields = encodeURIComponent(
      'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,size,parents,trashed,modifiedTime))',
    );
    const data = await this.driveGet<DriveChangesListResponse>(
      `/changes?pageToken=${encodeURIComponent(cursor)}&fields=${fields}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&includeRemoved=true`,
    );

    const rootSet = new Set(rootFolderIds);
    const hasWildcardRoot = rootSet.has('root');
    const folderCache = new Map<string, { name: string; parentId?: string } | null>();
    const changes: StorageChange[] = [];

    for (const ch of data.changes ?? []) {
      if (ch.removed || !ch.file || ch.file.trashed) {
        changes.push({ type: 'delete', remoteId: ch.fileId });
        continue;
      }
      if (ch.file.mimeType === FOLDER_MIME_TYPE) {
        continue;
      }

      const resolved = await this.resolveAncestorPath(
        ch.file.name,
        ch.file.parents?.[0],
        rootSet,
        hasWildcardRoot,
        folderCache,
      );

      if (resolved === null) {
        // File is outside all configured library roots for this storageId; if previously tracked, remove it.
        changes.push({ type: 'delete', remoteId: ch.fileId });
        continue;
      }

      changes.push({
        type: 'upsert',
        remoteId: ch.file.id,
        file: {
          remoteId: ch.file.id,
          name: ch.file.name,
          path: resolved.path,
          size: ch.file.size ? Number(ch.file.size) : 0,
          mimeType: ch.file.mimeType,
          parentId: ch.file.parents?.[0],
          rootFolderId: resolved.rootFolderId,
          modifiedTime: ch.file.modifiedTime,
          isFolder: false,
        },
      });
    }

    const nextCursor = data.newStartPageToken ?? data.nextPageToken ?? cursor;
    const hasMore = Boolean(data.nextPageToken && !data.newStartPageToken);
    return { changes, nextCursor, hasMore };
  }

  private async resolveAncestorPath(
    fileName: string,
    initialParentId: string | undefined,
    rootSet: Set<string>,
    hasWildcardRoot: boolean,
    cache: Map<string, { name: string; parentId?: string } | null>,
  ): Promise<{ path: string; rootFolderId: string } | null> {
    const segments: string[] = [fileName];
    let currentParentId = initialParentId;
    let depth = 0;

    while (currentParentId && depth < 20) {
      if (rootSet.has(currentParentId)) {
        return {
          path: segments.reverse().join('/'),
          rootFolderId: currentParentId,
        };
      }

      let folderInfo = cache.get(currentParentId);
      if (folderInfo === undefined) {
        try {
          const meta = await this.driveGet<DriveApiFile>(
            `/files/${encodeURIComponent(currentParentId)}?fields=id,name,parents&supportsAllDrives=true`,
          );
          folderInfo = { name: meta.name, parentId: meta.parents?.[0] };
        } catch {
          folderInfo = null;
        }
        cache.set(currentParentId, folderInfo);
      }

      if (!folderInfo) {
        break;
      }

      segments.push(folderInfo.name);
      currentParentId = folderInfo.parentId;
      depth++;
    }

    if (hasWildcardRoot) {
      return {
        path: segments.reverse().join('/'),
        rootFolderId: 'root',
      };
    }
    return null;
  }

  public async resolveByPath(path: string, rootFolderId = 'root'): Promise<StorageFile | null> {
    const normalized = path.replace(/^\/+|\/+$/g, '');
    if (!normalized) return null;
    const segments = normalized.split('/').filter(Boolean);

    let parentId = rootFolderId;
    let lastFile: DriveApiFile | null = null;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const escaped = seg.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const isLast = i === segments.length - 1;
      const mimeFilter = isLast ? '' : ` and mimeType = '${FOLDER_MIME_TYPE}'`;
      const q = encodeURIComponent(
        `'${parentId}' in parents and name = '${escaped}' and trashed = false${mimeFilter}`,
      );
      const fields = encodeURIComponent('files(id,name,mimeType,size,parents,modifiedTime)');
      const data = await this.driveGet<DriveFilesListResponse>(
        `/files?q=${q}&fields=${fields}&pageSize=1&corpora=allDrives&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      );
      const found = data.files?.[0];
      if (!found) return null;
      lastFile = found;
      parentId = found.id;
    }

    if (!lastFile) return null;
    return {
      remoteId: lastFile.id,
      name: lastFile.name,
      path: normalized,
      size: lastFile.size ? Number(lastFile.size) : 0,
      mimeType: lastFile.mimeType,
      parentId: lastFile.parents?.[0],
      modifiedTime: lastFile.modifiedTime,
      isFolder: lastFile.mimeType === FOLDER_MIME_TYPE,
    };
  }

  public async getRedirectUrl(remoteId: string): Promise<string> {
    const token = await this.getAccessToken();
    return `${DRIVE_API_BASE}/files/${encodeURIComponent(remoteId)}?alt=media&supportsAllDrives=true&access_token=${encodeURIComponent(token)}`;
  }

  public async getPlayTarget(remoteId: string): Promise<PlayTarget> {
    const token = await this.getAccessToken();
    return {
      mode: 'proxy',
      url: `${DRIVE_API_BASE}/files/${encodeURIComponent(remoteId)}?alt=media&supportsAllDrives=true`,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    };
  }

  public async readRange(remoteId: string, offset: number, length: number): Promise<Uint8Array | null> {
    const target = await this.getPlayTarget(remoteId);
    const end = offset + length - 1;
    const headers = new Headers(target.mode === 'proxy' ? target.headers : undefined);
    headers.set('Range', `bytes=${offset}-${end}`);
    const response = await this.fetchFn(target.url, { headers });
    const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/);
    if (response.status !== 206 || !response.body || !range ||
        Number(range[1]) !== offset || Number(range[2]) !== end) {
      await response.body?.cancel();
      return null;
    }

    const body = response.body.getReader();
    const bytes = new Uint8Array(length);
    let received = 0;
    try {
      for (;;) {
        const { value, done } = await body.read();
        if (done) return received === length ? bytes : null;
        if (received + value.length > length) return null;
        bytes.set(value, received);
        received += value.length;
      }
    } finally {
      await body.cancel();
    }
  }

  public async readSmallFile(remoteId: string): Promise<string> {
    const token = await this.getAccessToken();
    const res = await this.fetchFn(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(remoteId)}?alt=media&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to read small file ${remoteId}: HTTP ${res.status}`);
    }
    const contentLength = res.headers.get('content-length');
    if (contentLength && Number(contentLength) > MAX_SMALL_FILE_BYTES) {
      throw new Error(`File ${remoteId} exceeds small file size limit (${MAX_SMALL_FILE_BYTES} bytes)`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_SMALL_FILE_BYTES) {
      throw new Error(`File ${remoteId} exceeds small file size limit (${MAX_SMALL_FILE_BYTES} bytes)`);
    }
    return new TextDecoder('utf-8').decode(buf);
  }

  public async testConnection(): Promise<StorageTestResult> {
    try {
      const about = await this.driveGet<{
        user?: { emailAddress?: string; displayName?: string };
      }>('/about?fields=user(emailAddress,displayName)');
      return {
        ok: true,
        account:
          about.user?.emailAddress ??
          about.user?.displayName ??
          this.auth.serviceAccountEmail ??
          'Google Drive',
      };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  public async listFolders(parentId?: string): Promise<StorageFolder[]> {
    if (!parentId || parentId === '__roots__') {
      const result: StorageFolder[] = [];
      const seen = new Set<string>();
      const fields = encodeURIComponent('files(id,name)');

      // 1. Shared Drives (true top-level roots)
      try {
        const drivesData = await this.driveGet<{
          drives?: Array<{ id: string; name: string }>;
        }>('/drives?pageSize=100');
        for (const d of drivesData.drives ?? []) {
          if (!seen.has(d.id)) {
            seen.add(d.id);
            result.push({ id: d.id, name: `共享云端硬盘: ${d.name}`, isSharedDrive: true });
          }
        }
      } catch {
        // Personal accounts without Shared Drives may not support /drives
      }

      // 2. Directly shared folders only (sharedWithMe=true never returns nested subfolders)
      try {
        const qShared = encodeURIComponent(
          `sharedWithMe = true and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`,
        );
        const sharedData = await this.driveGet<DriveFilesListResponse>(
          `/files?q=${qShared}&fields=${fields}&orderBy=name&pageSize=200&corpora=allDrives&supportsAllDrives=true&includeItemsFromAllDrives=true`,
        );
        for (const f of sharedData.files ?? []) {
          if (!seen.has(f.id)) {
            seen.add(f.id);
            result.push({ id: f.id, name: f.name });
          }
        }
      } catch {
        // Ignore if query fails
      }

      // 3. Direct children of My Drive root (for OAuth2 or owned folders)
      try {
        const qRoot = encodeURIComponent(
          `'root' in parents and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`,
        );
        const rootData = await this.driveGet<DriveFilesListResponse>(
          `/files?q=${qRoot}&fields=${fields}&orderBy=name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`,
        );
        for (const f of rootData.files ?? []) {
          if (!seen.has(f.id)) {
            seen.add(f.id);
            result.push({ id: f.id, name: f.name });
          }
        }
      } catch {
        // Ignore if query fails
      }

      return result;
    }

    const q = encodeURIComponent(
      `'${parentId}' in parents and mimeType = '${FOLDER_MIME_TYPE}' and trashed = false`,
    );
    const fields = encodeURIComponent('files(id,name)');
    const data = await this.driveGet<DriveFilesListResponse>(
      `/files?q=${q}&fields=${fields}&orderBy=name&pageSize=200&corpora=allDrives&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    );

    return (data.files ?? []).map((f) => ({
      id: f.id,
      name: f.name,
    }));
  }
}
