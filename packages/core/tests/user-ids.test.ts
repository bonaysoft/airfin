import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/schema';
import {
  HOST_PASSWORD,
  HOST_TOKEN,
  HOST_USER,
  type HostAccount,
  createHost,
  wireUserId,
} from './helpers/host';

const GUID_N = /^[0-9a-f]{32}$/;

const dashed = (id: string) =>
  `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;

// Every notation of a Guid that Jellyfin accepts in a request.
const notations = (id: string) => ({
  undashed: id,
  dashed: dashed(id),
  upper: id.toUpperCase(),
  'dashed upper': dashed(id).toUpperCase(),
});

const ADMIN: HostAccount = {
  user: { id: 'Bk3Fz8QwLm2Np5Rt7Vx9Yc1De4Gh6JsA', name: 'root', isAdmin: true, allowedLibraryIds: null },
  password: 'root-password',
  token: 'admin-session-token',
};
const ALICE: HostAccount = { user: HOST_USER, password: HOST_PASSWORD, token: HOST_TOKEN };

async function hostWithMovie(accounts?: HostAccount[]) {
  const host = await createHost({ basePath: '/jellyfin', accounts });
  await host.addLibrary('lib-movies', 'movies');
  const movie = await host.catalog.findOrCreateItem(
    { type: 'Movie', provider: 'tmdb-movie', externalId: '27205' },
    { libraryId: 'lib-movies', card: { title: 'Inception', year: 2010 } },
  );
  await host.catalog.addFile(movie.id, {
    storageId: 'host-drive',
    remoteId: 'file-inception',
    path: 'Movies/Inception (2010)/Inception (2010).mkv',
    name: 'Inception (2010).mkv',
    size: 4_000_000_000,
  });
  return { host, movie };
}

async function signIn(host: Awaited<ReturnType<typeof createHost>>, name: string, password: string) {
  const res = await host.req('/jellyfin/Users/AuthenticateByName', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ Username: name, Pw: password }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { User: { Id: string }; SessionInfo: { UserId: string } };
}

describe('user ids on the wire', () => {
  it('user-ids-1: sends a non-Guid host id to clients as a 32-hex Guid', async () => {
    const { host } = await hostWithMovie();
    const wireId = wireUserId(HOST_USER.id);
    expect(wireId).toMatch(GUID_N);

    const session = await signIn(host, HOST_USER.name, HOST_PASSWORD);
    expect(session.User.Id).toBe(wireId);
    expect(session.SessionInfo.UserId).toBe(wireId);

    const me = (await (await host.authed('/jellyfin/Users/Me')).json()) as { Id: string };
    expect(me.Id).toBe(wireId);
  });

  for (const [notation, id] of Object.entries(notations(wireUserId(HOST_USER.id)))) {
    it(`user-ids-2: accepts the user's Guid written ${notation}`, async () => {
      const { host, movie } = await hostWithMovie();

      const views = await host.authed(`/jellyfin/Users/${id}/Views`);
      expect(views.status).toBe(200);

      const user = await host.authed(`/jellyfin/Users/${id}`);
      expect(user.status).toBe(200);
      expect(await user.json()).toMatchObject({ Id: wireUserId(HOST_USER.id), Name: HOST_USER.name });

      const items = await host.authed(`/jellyfin/Items?UserId=${id}&Recursive=true&IncludeItemTypes=Movie`);
      expect(items.status).toBe(200);
      const body = (await items.json()) as { Items: Array<{ Id: string }> };
      expect(body.Items.map((i) => i.Id)).toEqual([movie.id]);
    });
  }

  it("user-ids-3: keeps storing a user's data under the host's own id", async () => {
    const { host, movie } = await hostWithMovie();
    const id = dashed(wireUserId(HOST_USER.id)).toUpperCase();

    const res = await host.authed(`/jellyfin/Users/${id}/PlayedItems/${movie.id}`, { method: 'POST' });
    expect(res.status).toBe(200);

    const rows = await host.db
      .select()
      .from(schema.userPlayback)
      .where(and(eq(schema.userPlayback.itemId, movie.id), eq(schema.userPlayback.isPlayed, true)));
    expect(rows.map((r) => r.userId)).toEqual([HOST_USER.id]);
  });

  it("user-ids-4: lets an admin address another user by that user's Guid", async () => {
    const { host } = await hostWithMovie([ALICE, ADMIN]);
    const aliceWire = wireUserId(ALICE.user.id);

    for (const id of Object.values(notations(aliceWire))) {
      const views = await host.authed(`/jellyfin/Users/${id}/Views`, undefined, ADMIN.token);
      expect(views.status).toBe(200);
      const user = await host.authed(`/jellyfin/Users/${id}`, undefined, ADMIN.token);
      expect(user.status).toBe(200);
      expect(await user.json()).toMatchObject({ Id: aliceWire, Name: ALICE.user.name });
    }
  });

  it('user-ids-4: forbids a non-admin from addressing another user', async () => {
    const { host } = await hostWithMovie([ALICE, ADMIN]);
    const adminWire = wireUserId(ADMIN.user.id);

    expect((await host.authed(`/jellyfin/Users/${adminWire}/Views`)).status).toBe(403);
    expect((await host.authed(`/jellyfin/Users/${dashed(adminWire)}`)).status).toBe(403);
    expect((await host.authed(`/jellyfin/Items?UserId=${adminWire}&Recursive=true`)).status).toBe(403);
  });

  it('user-ids-5: sends a host Guid undashed and in lower case, and accepts it in any notation', async () => {
    const uuidUser: HostAccount = {
      user: { id: '3F2504E0-4F89-11D3-9A0C-0305E82C3301', name: 'bob', isAdmin: false, allowedLibraryIds: null },
      password: 'bob-password',
      token: 'bob-session-token',
    };
    const { host } = await hostWithMovie([uuidUser]);
    const wireId = '3f2504e04f8911d39a0c0305e82c3301';

    const session = await signIn(host, 'bob', 'bob-password');
    expect(session.User.Id).toBe(wireId);
    expect(session.SessionInfo.UserId).toBe(wireId);

    for (const id of [uuidUser.user.id, ...Object.values(notations(wireId))]) {
      const views = await host.authed(`/jellyfin/Users/${id}/Views`, undefined, uuidUser.token);
      expect(views.status).toBe(200);
    }
  });
});
