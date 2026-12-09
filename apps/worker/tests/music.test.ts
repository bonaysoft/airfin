import { describe, expect, it } from 'vitest';
import { createTestEnv } from './helpers/test-env';

describe('Music libraries', () => {
  it('files tracks under their album and artist, and drops them once their files are gone', async () => {
    const { req, mockStorage, sqlite } = createTestEnv();
    const adminHeaders = {
      Authorization: 'Bearer test-admin-token',
      'Content-Type': 'application/json',
    };

    const created = await req('/api/admin/libraries', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Music',
        collectionType: 'music',
        storageId: 'mock-drive',
        rootFolderId: 'Music',
      }),
    });
    expect(created.status).toBe(201);

    await req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'listener', password: 'pw', isAdmin: true }),
    });
    const auth = (await (
      await req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'listener', Pw: 'pw' }),
      })
    ).json()) as { AccessToken: string };
    const headers = { 'X-Emby-Token': auth.AccessToken };

    await mockStorage.upsertFile({
      remoteId: 't1',
      path: 'Music/Daft Punk/Discovery (2001)/01 - One More Time.flac',
    });
    await mockStorage.upsertFile({
      remoteId: 't2',
      path: 'Music/Daft Punk/Discovery (2001)/02 - Aerodynamic.flac',
    });

    const sync = (await (
      await req('/api/admin/sync', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ storageId: 'mock-drive' }),
      })
    ).json()) as { results: Array<{ added: number; errors: string[] }> };
    expect(sync.results[0]).toMatchObject({ added: 2, errors: [] });

    const typeCounts = () =>
      sqlite
        .prepare(
          'SELECT type, count(*) AS n FROM jf_media_items WHERE deleted_at IS NULL AND added_at IS NOT NULL GROUP BY type ORDER BY type',
        )
        .all();
    expect(typeCounts()).toEqual([
      { type: 'Audio', n: 2 },
      { type: 'MusicAlbum', n: 1 },
      { type: 'MusicArtist', n: 1 },
    ]);

    const albums = async () =>
      (await (
        await req('/Items?IncludeItemTypes=MusicAlbum&Recursive=true', { headers })
      ).json()) as { Items: Array<{ Name: string }> };
    expect((await albums()).Items.map((a) => a.Name)).toEqual(['Discovery']);

    const syncAfterDelete = async (remoteId: string) => {
      await mockStorage.deleteFile(remoteId);
      await req('/api/admin/sync', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ storageId: 'mock-drive' }),
      });
    };

    await syncAfterDelete('t1');
    expect((await albums()).Items.map((a) => a.Name)).toEqual(['Discovery']);

    await syncAfterDelete('t2');
    expect((await albums()).Items).toEqual([]);
    expect(typeCounts()).toEqual([]);
  });

  it('announces a playlist by the media it holds [spec: playlists-1]', async () => {
    const { req, mockStorage } = createTestEnv();
    const adminHeaders = {
      Authorization: 'Bearer test-admin-token',
      'Content-Type': 'application/json',
    };

    await req('/api/admin/libraries', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Music',
        collectionType: 'music',
        storageId: 'mock-drive',
        rootFolderId: 'Music',
      }),
    });
    await req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'collector', password: 'pw', isAdmin: true }),
    });
    const auth = (await (
      await req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'collector', Pw: 'pw' }),
      })
    ).json()) as { AccessToken: string };
    const headers = { 'X-Emby-Token': auth.AccessToken };

    await mockStorage.upsertFile({
      remoteId: 'p1',
      path: 'Music/Daft Punk/Discovery (2001)/01 - One More Time.flac',
    });
    await mockStorage.upsertFile({
      remoteId: 'p2',
      path: 'Music/Daft Punk/Discovery (2001)/02 - Aerodynamic.flac',
    });
    await req('/api/admin/sync', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ storageId: 'mock-drive' }),
    });

    const tracks = (await (
      await req('/Items?IncludeItemTypes=Audio&Recursive=true', { headers })
    ).json()) as { Items: Array<{ Id: string }> };
    expect(tracks.Items).toHaveLength(2);

    const created = await req('/Playlists', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ Name: 'Discovery', Ids: tracks.Items.map((t) => t.Id) }),
    });
    expect(created.status).toBe(200);
    const { Id: playlistId } = (await created.json()) as { Id: string };

    const detail = (await (
      await req(`/Items/${playlistId}`, { headers })
    ).json()) as { MediaType?: string };
    expect(detail.MediaType).toBe('Audio');

    const lists = (await (
      await req('/Items?IncludeItemTypes=Playlist', { headers })
    ).json()) as { Items: Array<{ Id: string; MediaType?: string }> };
    expect(lists.Items.find((l) => l.Id === playlistId)?.MediaType).toBe('Audio');
  });
});
