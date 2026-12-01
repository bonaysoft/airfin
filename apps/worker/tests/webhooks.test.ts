import { describe, expect, it } from 'vitest';
import { toHex } from '../src/utils/crypto';
import { createTestEnv } from './helpers/test-env';

async function signHmac(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `sha256=${toHex(new Uint8Array(sig))}`;
}

describe('Webhook adapters & Library refresh', () => {
  it('handles generic webhook upsert, delete, and secret validation', async () => {
    const { req, mockStorage } = createTestEnv({ webhookSecret: 'wh-secret' });

    // Create a Movies library
    const libRes = await req('/api/admin/libraries', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Movies',
        collectionType: 'movies',
        storageId: 'mock-drive',
        rootFolderId: 'Movies',
      }),
    });
    expect(libRes.status).toBe(201);

    // Reject missing secret
    const unauth = await req('/api/webhooks/generic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'storage.sync' }),
    });
    expect(unauth.status).toBe(401);

    await mockStorage.upsertFile({
      remoteId: 'mov-1',
      path: 'Movies/The Matrix (1999) {tmdb-603}.mkv',
      size: 4_000_000_000,
    });

    // Upsert via generic webhook
    const upsertRes = await req('/api/webhooks/generic', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Secret': 'wh-secret',
      },
      body: JSON.stringify({
        type: 'media.upsert',
        storageId: 'mock-drive',
        path: 'Movies/The Matrix (1999) {tmdb-603}.mkv',
        hint: { tmdbId: 603, runtimeTicks: 81600000000 },
      }),
    });
    expect(upsertRes.status).toBe(200);
    const upsertData = (await upsertRes.json()) as { result: { added: number } };
    expect(upsertData.result.added).toBe(1);

    // Delete via generic webhook
    const delRes = await req('/api/webhooks/generic', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wh-secret',
      },
      body: JSON.stringify({
        type: 'media.delete',
        storageId: 'mock-drive',
        remoteId: 'mov-1',
      }),
    });
    expect(delRes.status).toBe(200);
    const delData = (await delRes.json()) as { result: { deleted: number } };
    expect(delData.result.deleted).toBe(1);
  });

  it('verifies HolyArrs HMAC-SHA256 signature and translates import/delete events', async () => {
    const secret = 'holy-secret-123';
    const { req, mockStorage } = createTestEnv({ holyarrsSecret: secret });

    await req('/api/admin/libraries', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Movies',
        collectionType: 'movies',
        storageId: 'mock-drive',
        rootFolderId: 'Movies',
      }),
    });

    await mockStorage.upsertFile({
      remoteId: 'holy-1',
      path: 'Movies/Interstellar (2014) {tmdb-157336}.mkv',
    });

    const payload = JSON.stringify({
      event: 'import',
      storageId: 'mock-drive',
      path: 'Movies/Interstellar (2014) {tmdb-157336}.mkv',
      tmdbId: 157336,
    });

    // Invalid signature -> 401
    const badRes = await req('/api/webhooks/holyarrs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-HolyArrs-Signature': 'sha256=deadbeef',
      },
      body: payload,
    });
    expect(badRes.status).toBe(401);

    // Valid signature -> 200
    const sig = await signHmac(payload, secret);
    const okRes = await req('/api/webhooks/holyarrs', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-HolyArrs-Signature': sig,
      },
      body: payload,
    });
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { translated: string; result: { added: number } };
    expect(okData.translated).toBe('media.upsert');
    expect(okData.result.added).toBe(1);
  });

  it('handles Sonarr/Radarr webhook and native /Library/Refresh', async () => {
    const { req, mockStorage } = createTestEnv();

    await req('/api/admin/libraries', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Shows',
        collectionType: 'tvshows',
        storageId: 'mock-drive',
        rootFolderId: 'Shows',
      }),
    });

    await mockStorage.upsertFile({
      remoteId: 'ep-1',
      path: 'Shows/Severance (2022) {tmdb-95396}/Season 01/S01E01 - Good News About Hell.mkv',
    });

    // Sonarr Download event
    const arrRes = await req('/api/webhooks/arr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventType: 'Download',
        storageId: 'mock-drive',
        series: { tmdbId: 95396, title: 'Severance' },
        episodeFile: {
          relativePath:
            'Shows/Severance (2022) {tmdb-95396}/Season 01/S01E01 - Good News About Hell.mkv',
          size: 1_500_000_000,
        },
      }),
    });
    expect(arrRes.status).toBe(200);
    const arrData = (await arrRes.json()) as { translated: string; result: { added: number } };
    expect(arrData.translated).toBe('media.upsert');
    expect(arrData.result.added).toBe(1);

    // Native /Library/Refresh with ADMIN_TOKEN as api_key
    await mockStorage.upsertFile({
      remoteId: 'ep-2',
      path: 'Shows/Severance (2022) {tmdb-95396}/Season 01/S01E02 - Half Loop.mkv',
    });
    const refreshRes = await req('/Library/Refresh?api_key=test-admin-token', {
      method: 'POST',
    });
    expect(refreshRes.status).toBe(200);
    const refreshData = (await refreshRes.json()) as {
      results: Array<{ added: number; updated: number }>;
    };
    expect(refreshData.results[0]!.added).toBeGreaterThanOrEqual(1);
  });
});
