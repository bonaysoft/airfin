import { describe, expect, it, vi } from 'vitest';
import { GoogleDriveProvider, signServiceAccountJwt } from '../src/storage/gdrive';

async function generateTestRsaKeyPairPem(): Promise<{
  privateKeyPem: string;
  publicKey: CryptoKey;
}> {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const bytes = new Uint8Array(pkcs8);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const b64 = btoa(binary);
  const privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
  return { privateKeyPem, publicKey: keyPair.publicKey };
}

function base64UrlToBytes(str: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

describe('GoogleDriveProvider', () => {
  it('reads only the requested bytes and cancels a full-file response', async () => {
    const canceled = vi.fn();
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3), {
        status: 206, headers: { 'Content-Range': 'bytes 10-12/100000000' },
      }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel: canceled })))
      .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2), {
        status: 206, headers: { 'Content-Range': 'bytes 10-12/100000000' },
      }))
      .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3, 4), {
        status: 206, headers: { 'Content-Range': 'bytes 10-12/100000000' },
      }));
    const provider = new GoogleDriveProvider(
      'gdrive',
      { serviceAccountEmail: 'unused', privateKey: 'unused' },
      { fetchFn },
    );
    vi.spyOn(provider, 'getAccessToken').mockResolvedValue('test-token');

    expect(await provider.readRange('song', 10, 3)).toEqual(Uint8Array.of(1, 2, 3));
    expect(new Headers(fetchFn.mock.calls[0]?.[1]?.headers).get('Range')).toBe('bytes=10-12');
    expect(await provider.readRange('song', 10, 3)).toBeNull();
    expect(canceled).toHaveBeenCalledOnce();
    expect(await provider.readRange('song', 10, 3)).toBeNull();
    expect(await provider.readRange('song', 10, 3)).toBeNull();
  });

  it('signs a verifiable RS256 Service Account JWT using Web Crypto', async () => {
    const { privateKeyPem, publicKey } = await generateTestRsaKeyPairPem();
    const jwt = await signServiceAccountJwt(
      'airfin@test-project.iam.gserviceaccount.com',
      privateKeyPem,
      1_700_000_000,
    );

    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);

    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0]!)));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1]!)));

    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload.iss).toBe('airfin@test-project.iam.gserviceaccount.com');
    expect(payload.scope).toBe('https://www.googleapis.com/auth/drive.readonly');
    expect(payload.aud).toBe('https://oauth2.googleapis.com/token');
    expect(payload.iat).toBe(1_700_000_000);
    expect(payload.exp).toBe(1_700_003_600);

    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      base64UrlToBytes(parts[2]!),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    expect(valid).toBe(true);
  });

  it('caches access_token in KV and builds 302 direct redirect URL', async () => {
    const { privateKeyPem } = await generateTestRsaKeyPairPem();
    const kvMap = new Map<string, string>();
    const kv = {
      get: vi.fn(async (k: string) => kvMap.get(k) ?? null),
      put: vi.fn(async (k: string, v: string) => {
        kvMap.set(k, v);
      }),
    } as unknown as KVNamespace;

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ access_token: 'ya29.test-token', expires_in: 3600 }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const provider1 = new GoogleDriveProvider(
      'gdrive-1',
      { serviceAccountEmail: 'sa@test.iam.gserviceaccount.com', privateKey: privateKeyPem },
      { kv, fetchFn },
    );

    const redirectUrl = await provider1.getRedirectUrl('file_abc123');
    expect(redirectUrl).toBe(
      'https://www.googleapis.com/drive/v3/files/file_abc123?alt=media&supportsAllDrives=true&access_token=ya29.test-token',
    );
    expect(kv.put).toHaveBeenCalledTimes(1);

    // Second provider instance sharing same KV should hit KV cache without calling OAuth
    const provider2 = new GoogleDriveProvider(
      'gdrive-1',
      { serviceAccountEmail: 'sa@test.iam.gserviceaccount.com', privateKey: privateKeyPem },
      { kv, fetchFn },
    );
    const token2 = await provider2.getAccessToken();
    expect(token2).toBe('ya29.test-token');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('supports initial directory scan, incremental changes.list, and readSmallFile', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ access_token: 'ya29.oauth-token', expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (url.includes('/changes/startPageToken')) {
        return new Response(JSON.stringify({ startPageToken: '100' }), { status: 200 });
      }
      if (url.includes('/files?q=') && url.includes('root-folder')) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'sub-folder',
                name: 'Inception (2010) {tmdb-27205}',
                mimeType: 'application/vnd.google-apps.folder',
                parents: ['root-folder'],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files?q=') && url.includes('sub-folder')) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'vid-1',
                name: 'Inception (2010).mkv',
                mimeType: 'video/x-matroska',
                size: '1500000000',
                parents: ['sub-folder'],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/changes?pageToken=100')) {
        return new Response(
          JSON.stringify({
            newStartPageToken: '105',
            changes: [
              { fileId: 'vid-1', removed: true },
              {
                fileId: 'vid-2',
                removed: false,
                file: {
                  id: 'vid-2',
                  name: 'Interstellar (2014).mkv',
                  mimeType: 'video/x-matroska',
                  size: '2000000000',
                  parents: ['root-folder'],
                  trashed: false,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files/sub-1?alt=media')) {
        return new Response('1\n00:00:01,000 --> 00:00:03,000\nHello World\n', { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const provider = new GoogleDriveProvider(
      'gdrive-oauth',
      { clientId: 'cid', clientSecret: 'csec', refreshToken: 'rtok' },
      { fetchFn },
    );

    // Initial scan
    const init = await provider.listChanges(null, 'root-folder');
    expect(init.nextCursor).toBe('100');
    expect(init.changes).toHaveLength(1);
    expect(init.changes[0]!.file?.path).toBe('Inception (2010) {tmdb-27205}/Inception (2010).mkv');

    // Incremental sync
    const inc = await provider.listChanges('100', 'root-folder');
    expect(inc.nextCursor).toBe('105');
    expect(inc.changes).toHaveLength(2);
    expect(inc.changes[0]).toEqual({ type: 'delete', remoteId: 'vid-1' });
    expect(inc.changes[1]!.type).toBe('upsert');
    expect(inc.changes[1]!.file?.path).toBe('Interstellar (2014).mkv');

    // Read small file
    const srt = await provider.readSmallFile('sub-1');
    expect(srt).toContain('Hello World');
  });

  it('handles multi-library shared storageId without cross-library deletion or cursor drift', async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ access_token: 'ya29.shared-token', expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (url.includes('/changes/startPageToken')) {
        return new Response(JSON.stringify({ startPageToken: '200' }), { status: 200 });
      }
      if (url.includes('/files?q=') && url.includes('folder-movies')) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'mov-1',
                name: 'Inception (2010) {tmdb-27205}.mkv',
                mimeType: 'video/x-matroska',
                size: '1000000',
                parents: ['folder-movies'],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files?q=') && url.includes('folder-shows')) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'show-dir',
                name: 'Severance (2022) {tmdb-95396}',
                mimeType: 'application/vnd.google-apps.folder',
                parents: ['folder-shows'],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files?q=') && url.includes('show-dir')) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'ep-1',
                name: 'S01E01.mkv',
                mimeType: 'video/x-matroska',
                size: '500000',
                parents: ['show-dir'],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files/show-dir?fields=')) {
        return new Response(
          JSON.stringify({
            id: 'show-dir',
            name: 'Severance (2022) {tmdb-95396}',
            parents: ['folder-shows'],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/files/outside-dir?fields=')) {
        return new Response(
          JSON.stringify({
            id: 'outside-dir',
            name: 'Random',
            parents: ['some-other-root'],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/changes?pageToken=200')) {
        return new Response(
          JSON.stringify({
            newStartPageToken: '205',
            changes: [
              {
                // Update in Shows library must NOT be treated as outside Movies
                fileId: 'ep-2',
                removed: false,
                file: {
                  id: 'ep-2',
                  name: 'S01E02.mkv',
                  mimeType: 'video/x-matroska',
                  size: '510000',
                  parents: ['show-dir'],
                  trashed: false,
                },
              },
              {
                // File moved outside BOTH libraries should emit delete
                fileId: 'outside-file',
                removed: false,
                file: {
                  id: 'outside-file',
                  name: 'Old.mkv',
                  mimeType: 'video/x-matroska',
                  parents: ['outside-dir'],
                  trashed: false,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as unknown as typeof fetch;

    const provider = new GoogleDriveProvider(
      'gdrive-shared',
      { clientId: 'cid', clientSecret: 'csec', refreshToken: 'rtok' },
      { fetchFn },
    );

    // Initial scan across both roots
    const init = await provider.listChanges(null, ['folder-movies', 'folder-shows']);
    expect(init.nextCursor).toBe('200');
    expect(init.changes).toHaveLength(2);
    expect(init.changes.find((c) => c.remoteId === 'mov-1')?.file?.rootFolderId).toBe(
      'folder-movies',
    );
    expect(init.changes.find((c) => c.remoteId === 'ep-1')?.file?.rootFolderId).toBe(
      'folder-shows',
    );

    // Incremental sync across both roots
    const inc = await provider.listChanges('200', ['folder-movies', 'folder-shows']);
    expect(inc.nextCursor).toBe('205');
    expect(inc.changes).toEqual([
      {
        type: 'upsert',
        remoteId: 'ep-2',
        file: expect.objectContaining({
          remoteId: 'ep-2',
          path: 'Severance (2022) {tmdb-95396}/S01E02.mkv',
          rootFolderId: 'folder-shows',
        }),
      },
      {
        type: 'delete',
        remoteId: 'outside-file',
      },
    ]);
  });
});
