import { MediaCatalog } from '@tftt/airfin-core';
import { describe, expect, it } from 'vitest';
import { cover, flac, m4a, mp3 } from './audio-fixtures';
import { createDb } from '../src/db';
import { createTestEnv } from './helpers/test-env';

async function musicLibrary() {
  const { req, mockStorage, db, registry, sqlite } = createTestEnv();
  const admin = { Authorization: 'Bearer test-admin-token', 'Content-Type': 'application/json' };
  expect((await req('/api/admin/libraries', {
    method: 'POST', headers: admin,
    body: JSON.stringify({ name: 'Music', collectionType: 'music', storageId: 'mock-drive', rootFolderId: 'Music' }),
  })).status).toBe(201);
  await req('/api/admin/users', {
    method: 'POST', headers: admin,
    body: JSON.stringify({ username: 'listener', password: 'pw', isAdmin: true }),
  });
  const auth = await (await req('/Users/AuthenticateByName', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ Username: 'listener', Pw: 'pw' }),
  })).json() as { AccessToken: string };
  const headers = { 'X-Emby-Token': auth.AccessToken, 'Content-Type': 'application/json' };
  const objects = new Map<string, Buffer>();
  const reads: Array<{ id: string; offset: number; length: number }> = [];
  Object.assign(mockStorage, {
    async readRange(id: string, offset: number, length: number) {
      reads.push({ id, offset, length });
      return objects.get(id)?.subarray(offset, offset + length) ?? null;
    },
  });

  return {
    req, headers, objects, reads, db, registry, sqlite,
    async seed(id: string, path: string, data: Buffer) {
      await mockStorage.upsertFile({ remoteId: id, path: 'Music/' + path, size: data.length });
      objects.set(id, data);
    },
    async scan() {
      const res = await req('/api/admin/sync', {
        method: 'POST', headers: admin, body: JSON.stringify({ storageId: 'mock-drive' }),
      });
      expect(res.status).toBe(200);
      const body = await res.json() as { results: Array<{ errors: string[] }> };
      expect(body.results[0]?.errors).toEqual([]);
    },
    async tracks() {
      const res = await req('/Items?IncludeItemTypes=Audio&Recursive=true', { headers });
      expect(res.status).toBe(200);
      return (await res.json() as { Items: Array<{ Id: string; Name: string; RunTimeTicks?: number }> }).Items;
    },
  };
}

describe('scanned audio', () => {
  it.each([
    ['mp3', mp3()], ['mp3', mp3('Info', 3)], ['mp3', mp3('CBR', 2)],
    ['flac', flac()], ['m4a', m4a()], ['m4a', m4a({ fastStart: false, longDuration: true })],
  ] as const)('reads %s duration, tags and cover in ranges [spec: music-5]', async (ext, data) => {
    const host = await musicLibrary();
    await host.seed('song', 'Song.' + ext, data);
    await host.scan();

    const [track] = await host.tracks();
    expect(track).toMatchObject({
      Name: 'Song', Artists: ['Tag Artist'], Album: 'Tag Album', ParentIndexNumber: 2, IndexNumber: 7,
      RunTimeTicks: 60_000_000, ImageTags: { Primary: expect.any(String) },
    });
    const info = await host.req('/Items/' + track!.Id + '/PlaybackInfo', { method: 'POST', headers: host.headers });
    expect(await info.json()).toMatchObject({ MediaSources: [{ RunTimeTicks: 60_000_000, Bitrate: expect.any(Number) }] });
    expect(host.reads.length).toBeGreaterThan(0);
    expect(host.reads.reduce((sum, read) => sum + read.length, 0)).toBeLessThan(data.length / 2);
    const imagePath = '/Items/' + track!.Id + '/Images/Primary';
    expect((await host.req(imagePath)).status).toBe(401);
    const image = await host.req(imagePath, { headers: host.headers });
    expect(image.status).toBe(200);
    expect(image.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(cover);
  });

  it('keeps the artist, album, disc and track supplied by the path [spec: music-5]', async () => {
    const host = await musicLibrary();
    await host.seed('song', 'Path Artist/Path Album/CD 4/09 - Song.flac', flac());
    await host.scan();
    expect(await host.tracks()).toEqual([expect.objectContaining({
      Artists: ['Path Artist'], Album: 'Path Album', ParentIndexNumber: 4, IndexNumber: 9, RunTimeTicks: 60_000_000,
    })]);
  });

  it('backfills an unchanged track and records completed playback [spec: music-6]', async () => {
    const host = await musicLibrary();
    const data = flac();
    const ids = Array.from({ length: 9 }, (_, index) => String(index + 1));
    for (const id of ids) {
      await host.seed(id, `Artist/Album/${id} - Song ${id}.flac`, data);
      host.objects.delete(id);
    }
    await host.scan();
    const originals = await host.tracks();
    expect(originals).toHaveLength(ids.length);
    expect(originals.every((track) => track.RunTimeTicks === undefined)).toBe(true);
    const original = originals[0]!;

    const stopAt = (ticks: number) => host.req('/Sessions/Playing/Stopped', {
      method: 'POST', headers: host.headers,
      body: JSON.stringify({ ItemId: original.Id, PositionTicks: ticks }),
    });
    expect((await stopAt(10_000_000)).status).toBe(204);
    for (const id of ids) host.objects.set(id, data);
    await host.scan();

    const scanned = await host.tracks();
    expect(scanned.map((track) => track.Id)).toEqual(originals.map((track) => track.Id));
    expect(scanned.map((track) => track.RunTimeTicks)).toEqual(ids.map(() => 60_000_000));
    expect(scanned[0]).toMatchObject({
      UserData: { Played: false, PlaybackPositionTicks: 10_000_000 },
    });
    expect((await stopAt(60_000_000)).status).toBe(204);
    expect((await host.tracks())[0]).toMatchObject({ UserData: { Played: true, PlayCount: 1 } });
  });

  it('fills a missing duration for a host-identified track and keeps its catalog metadata', async () => {
    const host = await musicLibrary();
    const catalog = new MediaCatalog(createDb(host.db), { storage: host.registry });
    const [library] = host.sqlite.prepare("SELECT id FROM jf_libraries WHERE name = 'Music'").all();
    expect(library).toBeDefined();
    const item = await catalog.findOrCreateItem(
      { type: 'Audio', provider: 'musicbrainz-recording', externalId: 'host-recording' },
      { libraryId: String(library!.id), card: { title: 'Catalog Title' }, indexNumber: 4 },
    );
    host.objects.set('song', flac());
    await catalog.addFile(item.id, {
      storageId: 'mock-drive', remoteId: 'song', path: 'song.flac', name: 'song.flac', size: flac().length,
    });
    expect(await host.tracks()).toEqual([expect.objectContaining({
      Id: item.id, Name: 'Catalog Title', IndexNumber: 4, RunTimeTicks: 60_000_000,
    })]);
  });

  it('removes file-derived duration when a track is replaced with a truncated file [spec: music-7]', async () => {
    const host = await musicLibrary();
    const path = 'Artist/Album/01 - Song.flac';
    const data = flac();
    await host.seed('song', path, data);
    await host.scan();
    const [track] = await host.tracks();
    expect(track!.RunTimeTicks).toBe(60_000_000);
    await host.seed('song', path, data.subarray(0, 38));
    await host.scan();
    const [replaced] = await host.tracks();
    expect(replaced!.Id).toBe(track!.Id);
    expect(replaced!.RunTimeTicks).toBeUndefined();
  });

  it.each([
    ['mp3', mp3().subarray(0, 100)], ['flac', flac().subarray(0, 38)], ['m4a', m4a().subarray(0, 180)],
    ['mp3', mp3().subarray(0, mp3().length - 1)],
    ['flac', flac().subarray(0, 215)],
    ['m4a', m4a().subarray(0, m4a().length - 1)],
    ['mp3', Buffer.alloc(64_000)], ['flac', Buffer.alloc(64_000)], ['m4a', Buffer.alloc(64_000)],
  ] as const)('leaves duration absent for a corrupt or truncated %s [spec: music-7]', async (ext, data) => {
    const host = await musicLibrary();
    await host.seed('song', 'Artist/Album/01 - Song.' + ext, data);
    await host.scan();
    const [track] = await host.tracks();
    expect(track!.RunTimeTicks).toBeUndefined();
  });
});
