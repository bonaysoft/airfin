import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import { HOST_USER, createHost, wireUserId } from './helpers/host';

type Host = Awaited<ReturnType<typeof createHost>>;
type Playlist = { Id: string; Name: string; MediaType?: string; ChildCount?: number };

const USER = wireUserId(HOST_USER.id);

async function musicHost() {
  const host = await createHost({ basePath: '/jellyfin' });
  await host.addLibrary('lib-music', 'music');
  return host;
}

async function json<T>(host: Host, path: string, init?: RequestInit): Promise<T> {
  const res = await host.authed(`/jellyfin${path}`, init);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

// How a music client reads a playlist: in the list of playlists and opened on its own.
async function announced(host: Host, id: string) {
  const { Items } = await json<{ Items: Playlist[] }>(
    host,
    `/Users/${USER}/Items?IncludeItemTypes=Playlist&Recursive=true`,
  );
  const listed = Items.find((item) => item.Id === id);
  const opened = await json<Playlist>(host, `/Users/${USER}/Items/${id}`);
  expect(listed?.MediaType).toBe(opened.MediaType);
  return opened;
}

describe('the media a playlist is announced as [spec: playlists-1]', () => {
  it('keeps the media type a client creates an empty playlist with', async () => {
    const host = await musicHost();
    const audio = await json<{ Id: string }>(
      host,
      `/Playlists?Name=Road%20trip&MediaType=Audio&UserId=${USER}`,
      { method: 'POST' },
    );
    const video = await json<{ Id: string }>(host, '/Playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Name: 'Film night', MediaType: 'Video', UserId: USER }),
    });

    expect(await announced(host, audio.Id)).toMatchObject({ MediaType: 'Audio', ChildCount: 0 });
    expect(await announced(host, video.Id)).toMatchObject({ MediaType: 'Video', ChildCount: 0 });
  });

  it('announces a playlist created without a media type or entries as audio', async () => {
    const host = await musicHost();
    const { Id } = await json<{ Id: string }>(host, '/Playlists?Name=Untyped', { method: 'POST' });

    expect(await announced(host, Id)).toMatchObject({ MediaType: 'Audio' });
  });

  it('announces a playlist of tracks the library does not hold yet as audio', async () => {
    const host = await musicHost();
    const track = await host.catalog.findOrCreateItem(
      { type: 'Audio', provider: 'netease-song', externalId: '1' },
      { libraryId: 'lib-music', card: { title: 'Not downloaded yet' } },
    );
    // A host such as Airtrove keeps a synced playlist in the list tables itself.
    const now = Date.now();
    await host.db.insert(schema.customLists).values({
      id: 'synced', kind: 'Playlist', ownerUserId: HOST_USER.id, name: 'Synced',
      details: {}, createdAt: now, updatedAt: now,
    });
    await host.db.insert(schema.customListItems).values({
      id: 'synced-1', listId: 'synced', itemId: track.id, position: 0, createdAt: now, updatedAt: now,
    });

    expect(await announced(host, 'synced')).toMatchObject({ MediaType: 'Audio', ChildCount: 0 });
  });

  it('reads, plays and moves the held items mapped by the host while keeping the original entries', async () => {
    const aliases = new Map<string, string>();
    const host = await createHost({
      basePath: '/jellyfin',
      resolvePlaylistItems: async (ids) => new Map(ids.flatMap((id) => {
        const mapped = aliases.get(id);
        return mapped ? [[id, mapped]] : [];
      })),
    });
    await host.addLibrary('lib-music', 'music');
    const track = (id: string) => host.catalog.findOrCreateItem(
      { type: 'Audio', provider: 'test-song', externalId: id },
      { libraryId: 'lib-music', card: { title: id } },
    );
    const file = (id: string, name: string) => host.catalog.addFile(id, {
      storageId: 'host-drive', remoteId: name, path: name,
      name, size: 8, container: 'flac',
    });
    const first = await track('First');
    const last = await track('Last');
    const waiting = await track('Waiting');
    const manual = await track('Added');
    await file(first.id, 'first.flac');
    await file(last.id, 'last.flac');
    await file(manual.id, 'added.flac');
    const entries = await Promise.all(['Sync Waiting', 'Sync First', 'Sync Last'].map(track));
    for (const [index, item] of [waiting, first, last].entries()) {
      aliases.set(entries[index]!.id, item.id);
    }
    const now = Date.now();
    await host.db.insert(schema.customLists).values({
      id: 'synced', kind: 'Playlist', ownerUserId: HOST_USER.id, name: 'Synced',
      details: {}, createdAt: now, updatedAt: now,
    });
    await host.db.insert(schema.customListItems).values(entries.map((item, position) => ({
      id: `entry-${position}`, listId: 'synced', itemId: item.id, position,
      createdAt: now, updatedAt: now,
    })));

    const path = '/Playlists/synced/Items';
    type Items = { Items: Array<{ Id: string; PlaylistItemId: string }>; TotalRecordCount: number };
    const listed = async (url = path) => (await json<Items>(host, url)).Items.map(
      (item) => [item.Id, item.PlaylistItemId],
    );
    expect(await listed()).toEqual([[first.id, 'entry-1'], [last.id, 'entry-2']]);
    expect(await listed(`/Users/${USER}/Items?ParentId=synced`)).toEqual(await listed());
    expect(await announced(host, 'synced')).toMatchObject({ MediaType: 'Audio', ChildCount: 2 });
    const { MediaSources } = await json<{ MediaSources: Array<{ DirectStreamUrl: string }> }>(
      host, `/Items/${first.id}/PlaybackInfo`, { method: 'POST', body: '{}' },
    );
    const stream = await host.authed(`/jellyfin${MediaSources[0]!.DirectStreamUrl}`);
    expect(stream.status).toBe(302);
    expect(stream.headers.get('Location')).toBe('https://cdn.example.test/host-drive/first.flac');

    expect((await host.authed(`/jellyfin${path}/entry-2/Move/0`, { method: 'POST' })).status).toBe(204);
    expect(await listed()).toEqual([[last.id, 'entry-2'], [first.id, 'entry-1']]);
    expect((await host.authed(`/jellyfin${path}?Ids=${manual.id}`, { method: 'POST' })).status).toBe(204);
    expect((await host.authed(`/jellyfin${path}?EntryIds=entry-1`, { method: 'DELETE' })).status).toBe(204);
    await file(waiting.id, 'waiting.flac');
    expect((await listed()).map(([id]) => id)).toEqual([waiting.id, last.id, manual.id]);
    expect(await announced(host, 'synced')).toMatchObject({ ChildCount: 3 });
  });
});
