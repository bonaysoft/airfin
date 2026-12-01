import { describe, expect, it } from 'vitest';
import { createTestEnv } from './helpers/test-env';

describe('Guided Setup Wizard & D1 dynamic config', () => {
  it('auto-redirects / to /setup when uninitialized, initializes admin without ADMIN_TOKEN, configures settings/storages/folders, and locks init afterwards', async () => {
    const { req, mockStorage } = createTestEnv();

    // 1. Uninitialized state: / redirects to /setup, /api/setup/status reports initialized=false
    const rootRes = await req('/', { redirect: 'manual' });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get('Location')).toBe('/setup');

    const status0 = (await (await req('/api/setup/status')).json()) as {
      initialized: boolean;
      userCount: number;
    };
    expect(status0.initialized).toBe(false);
    expect(status0.userCount).toBe(0);

    // /setup HTML renders
    const setupPage = await req('/setup');
    expect(setupPage.status).toBe(200);
    expect(await setupPage.text()).toContain('初始化向导');

    // 2. Initialize first admin via /api/setup/init (no ADMIN_TOKEN needed)
    const initRes = await req('/api/setup/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverName: 'My Airfin',
        username: 'owner',
        password: 'super-password',
      }),
    });
    expect(initRes.status).toBe(201);
    const initData = (await initRes.json()) as { token: string; user: { isAdmin: boolean } };
    expect(initData.token).toBeTruthy();
    expect(initData.user.isAdmin).toBe(true);

    // Second call to /api/setup/init must be rejected (403)
    const initAgain = await req('/api/setup/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hacker', password: 'password123' }),
    });
    expect(initAgain.status).toBe(403);

    // 3. Use admin session token (NOT ADMIN_TOKEN) to update settings & add storage
    const adminSessionHeaders = {
      Authorization: `Bearer ${initData.token}`,
      'Content-Type': 'application/json',
    };

    const putSettings = await req('/api/admin/settings', {
      method: 'PUT',
      headers: adminSessionHeaders,
      body: JSON.stringify({
        tmdbApiKey: 'test-tmdb-key-123456',
        tmdbLanguage: 'zh-CN',
      }),
    });
    expect(putSettings.status).toBe(200);

    const getSettings = (await (
      await req('/api/admin/settings', { headers: adminSessionHeaders })
    ).json()) as {
      serverName: string;
      hasTmdbApiKey: boolean;
      tmdbApiKeyMasked: string;
    };
    expect(getSettings.serverName).toBe('My Airfin');
    expect(getSettings.hasTmdbApiKey).toBe(true);
    expect(getSettings.tmdbApiKeyMasked).toContain('••••');

    // 4. Add storage via Service Account JSON parsing
    const addSa = await req('/api/admin/storages', {
      method: 'POST',
      headers: adminSessionHeaders,
      body: JSON.stringify({
        id: 'gdrive-test',
        name: 'Test Drive',
        type: 'gdrive',
        serviceAccountJson: JSON.stringify({
          client_email: 'sa@demo.iam.gserviceaccount.com',
          private_key: '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n',
        }),
      }),
    });
    expect(addSa.status).toBe(201);

    const listStorages = (await (
      await req('/api/admin/storages', { headers: adminSessionHeaders })
    ).json()) as { storages: Array<{ id: string; authMode: string; accountHint?: string }> };
    const gd = listStorages.storages.find((s) => s.id === 'gdrive-test');
    expect(gd?.authMode).toBe('service_account');
    expect(gd?.accountHint).toBe('sa@demo.iam.gserviceaccount.com');

    // 5. Folder browsing on mock-drive
    await mockStorage.upsertFile({ remoteId: 'f1', path: 'Movies/Inception (2010).mkv' });
    await mockStorage.upsertFile({ remoteId: 'f2', path: 'Shows/Dark/S01E01.mkv' });

    const foldersRes = (await (
      await req('/api/admin/storages/mock-drive/folders', { headers: adminSessionHeaders })
    ).json()) as { folders: Array<{ id: string; name: string }> };
    expect(foldersRes.folders.map((f) => f.name)).toEqual(['Movies', 'Shows']);

    // 6. Complete setup
    const completeRes = await req('/api/setup/complete', {
      method: 'POST',
      headers: adminSessionHeaders,
    });
    expect(completeRes.status).toBe(200);

    // After initialization, / no longer redirects to /setup
    const rootAfter = await req('/', { redirect: 'manual' });
    expect(rootAfter.status).toBe(200);
  });
});
