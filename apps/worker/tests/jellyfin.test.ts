import { describe, expect, it } from 'vitest';
import { createTestEnv } from './helpers/test-env';

function mockTmdbFetch(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  if (url.includes('/movie/27205')) {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          id: 27205,
          imdb_id: 'tt1375666',
          title: '盗梦空间',
          original_title: 'Inception',
          overview: '梦中梦科幻经典',
          release_date: '2010-07-16',
          vote_average: 8.4,
          runtime: 148,
          poster_path: '/inception-poster.jpg',
          backdrop_path: '/inception-backdrop.jpg',
          genres: [{ name: '科幻' }, { name: '动作' }],
          credits: {
            cast: [{ id: 1, name: 'Leonardo DiCaprio', character: 'Cobb' }],
            crew: [{ id: 2, name: 'Christopher Nolan', job: 'Director' }],
          },
        }),
        { status: 200 },
      ),
    );
  }
  if (url.includes('/tv/1396/season/1/episode/1')) {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          name: '试播集',
          overview: '第一集简介',
          air_date: '2008-01-20',
          runtime: 58,
          still_path: '/bb-s1e1.jpg',
        }),
        { status: 200 },
      ),
    );
  }
  if (url.includes('/tv/1396/season/1/episode/2')) {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          name: '袋中之猫',
          overview: '第二集简介',
          air_date: '2008-01-27',
          runtime: 48,
          still_path: '/bb-s1e2.jpg',
        }),
        { status: 200 },
      ),
    );
  }
  if (url.includes('/tv/1396/season/1')) {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          name: '第 1 季',
          overview: '第一季',
          air_date: '2008-01-20',
          poster_path: '/bb-s1.jpg',
        }),
        { status: 200 },
      ),
    );
  }
  if (url.includes('/tv/1396')) {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          id: 1396,
          name: '绝命毒师',
          original_name: 'Breaking Bad',
          overview: '高中化学老师的故事',
          first_air_date: '2008-01-20',
          vote_average: 8.9,
          poster_path: '/bb-poster.jpg',
          backdrop_path: '/bb-backdrop.jpg',
          genres: [{ name: '剧情' }],
        }),
        { status: 200 },
      ),
    );
  }
  return Promise.resolve(new Response('Not Found', { status: 404 }));
}

describe('Jellyfin API, 302 DirectPlay, and multi-user isolation', () => {
  it('completes full lifecycle: admin setup, sync, auth, browsing, 302 playback, subtitles, progress isolation & deletion', async () => {
    const { req, mockStorage } = createTestEnv({
      tmdbApiKey: 'fake-tmdb-key',
      fetchFn: mockTmdbFetch,
    });

    const adminHeaders = {
      Authorization: 'Bearer test-admin-token',
      'Content-Type': 'application/json',
    };

    // 1. Create two libraries: Movies & Shows
    const moviesLib = (
      (await (
        await req('/api/admin/libraries', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            name: '电影',
            collectionType: 'movies',
            storageId: 'mock-drive',
            rootFolderId: 'Movies',
          }),
        })
      ).json()) as { library: { id: string } }
    ).library;

    const showsLib = (
      (await (
        await req('/api/admin/libraries', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            name: '剧集',
            collectionType: 'tvshows',
            storageId: 'mock-drive',
            rootFolderId: 'Shows',
          }),
        })
      ).json()) as { library: { id: string } }
    ).library;

    // 2. Create users: Alice (all libraries) and Bob (Movies only)
    const aliceCreated = (
      (await (
        await req('/api/admin/users', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            username: 'alice',
            password: 'alice-password',
            isAdmin: false,
            allowedLibraryIds: null,
          }),
        })
      ).json()) as { user: { id: string } }
    ).user;

    const bobCreated = (
      (await (
        await req('/api/admin/users', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            username: 'bob',
            password: 'bob-password',
            isAdmin: false,
            allowedLibraryIds: [moviesLib.id],
          }),
        })
      ).json()) as { user: { id: string } }
    ).user;

    // 3. Seed files in mock storage (movie + subtitle + 2 episodes) and sync
    await mockStorage.upsertFile({
      remoteId: 'f-inception',
      path: 'Movies/Inception (2010) {tmdb-27205}/Inception (2010).mkv',
      size: 12_000_000_000,
    });
    await mockStorage.upsertFile({
      remoteId: 'f-inception-sub',
      path: 'Movies/Inception (2010) {tmdb-27205}/Inception (2010).zh-CN.default.srt',
      content: '1\n00:00:01,000 --> 00:00:04,000\n你好，盗梦空间\n',
    });
    await mockStorage.upsertFile({
      remoteId: 'f-bb-s1e1',
      path: 'Shows/Breaking Bad (2008) {tmdb-1396}/Season 01/S01E01.mkv',
      size: 2_500_000_000,
    });
    await mockStorage.upsertFile({
      remoteId: 'f-bb-s1e2',
      path: 'Shows/Breaking Bad (2008) {tmdb-1396}/Season 01/S01E02.mkv',
      size: 2_400_000_000,
    });

    const syncRes = await req('/api/admin/sync', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ storageId: 'mock-drive' }),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as {
      results: Array<{ added: number; cursor: string }>;
    };
    expect(syncBody.results[0]!.added).toBe(4);
    expect(syncBody.results[0]!.cursor).toBe('4');

    // 4. Public Info & Jellyfin Auth for Alice and Bob
    const pubRes = await req('/System/Info/Public');
    expect(pubRes.status).toBe(200);
    expect(((await pubRes.json()) as { ServerName: string }).ServerName).toBe('Airfin Test');

    const aliceAuth = (await (
      await req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'MediaBrowser Client="Infuse", Device="Apple TV", DeviceId="atv-1", Version="8.0"',
        },
        body: JSON.stringify({ Username: 'alice', Pw: 'alice-password' }),
      })
    ).json()) as { AccessToken: string; User: { Id: string } };
    expect(aliceAuth.User.Id).toBe(aliceCreated.id);

    const bobAuth = (await (
      await req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'bob', Pw: 'bob-password' }),
      })
    ).json()) as { AccessToken: string; User: { Id: string } };
    expect(bobAuth.User.Id).toBe(bobCreated.id);

    const aliceHeader = {
      Authorization: `MediaBrowser Client="Infuse", Token="${aliceAuth.AccessToken}"`,
    };
    const bobHeader = { 'X-Emby-Token': bobAuth.AccessToken };

    // 5. Library permission isolation
    const aliceViews = (await (
      await req(`/Users/${aliceCreated.id}/Views`, { headers: aliceHeader })
    ).json()) as { Items: Array<{ Id: string; Name: string }> };
    expect(aliceViews.Items).toHaveLength(2);

    const bobViews = (await (
      await req(`/Users/${bobCreated.id}/Views`, { headers: bobHeader })
    ).json()) as { Items: Array<{ Id: string; Name: string }> };
    expect(bobViews.Items).toHaveLength(1);
    expect(bobViews.Items[0]!.Id).toBe(moviesLib.id);

    // 6. Browse Movies, TMDB poster 302 redirect, PlaybackInfo, 302 direct stream & subtitle
    const movieList = (await (
      await req(`/Users/${aliceCreated.id}/Items?ParentId=${moviesLib.id}&IncludeItemTypes=Movie`, {
        headers: aliceHeader,
      })
    ).json()) as { Items: Array<{ Id: string; Name: string; RunTimeTicks: number }> };
    expect(movieList.Items).toHaveLength(1);
    const inception = movieList.Items[0]!;
    expect(inception.Name).toBe('盗梦空间');

    // Poster 302 redirect to TMDB CDN
    const posterRes = await req(`/Items/${inception.Id}/Images/Primary`, { redirect: 'manual' });
    expect(posterRes.status).toBe(302);
    expect(posterRes.headers.get('Location')).toBe(
      'https://image.tmdb.org/t/p/w780/inception-poster.jpg',
    );

    // PlaybackInfo
    const pbInfo = (await (
      await req(`/Items/${inception.Id}/PlaybackInfo`, {
        method: 'POST',
        headers: aliceHeader,
      })
    ).json()) as {
      MediaSources: Array<{
        Id: string;
        SupportsDirectPlay: boolean;
        SupportsTranscoding: boolean;
        DirectStreamUrl: string;
        MediaStreams: Array<{ Type: string; DeliveryUrl?: string; Language?: string }>;
      }>;
    };
    const source = pbInfo.MediaSources[0]!;
    expect(source.SupportsDirectPlay).toBe(true);
    expect(source.SupportsTranscoding).toBe(false);
    expect(source.DirectStreamUrl).toContain(`/Videos/${inception.Id}/stream.mkv`);

    const subStream = source.MediaStreams.find((s) => s.Type === 'Subtitle');
    expect(subStream?.Language).toBe('chi');
    expect(subStream?.DeliveryUrl).toBeTruthy();

    // Stream endpoint MUST return 302 redirect directly to storage URL (GET & HEAD)
    const streamRes = await req(source.DirectStreamUrl, { redirect: 'manual' });
    expect(streamRes.status).toBe(302);
    expect(streamRes.headers.get('Location')).toBe(
      'https://mock-drive.airfin.local/v3/files/f-inception?alt=media&access_token=mock-direct-token',
    );

    const streamHeadRes = await req(source.DirectStreamUrl, {
      method: 'HEAD',
      redirect: 'manual',
    });
    expect(streamHeadRes.status).toBe(302);
    expect(streamHeadRes.headers.get('Location')).toBe(
      'https://mock-drive.airfin.local/v3/files/f-inception?alt=media&access_token=mock-direct-token',
    );

    const streamPlainHeadRes = await req(
      `/videos/${inception.Id}/stream?api_key=${aliceAuth.AccessToken}`,
      { method: 'HEAD', redirect: 'manual' },
    );
    expect(streamPlainHeadRes.status).toBe(302);
    expect(streamPlainHeadRes.headers.get('Location')).toBe(
      'https://mock-drive.airfin.local/v3/files/f-inception?alt=media&access_token=mock-direct-token',
    );

    // External subtitle endpoint returns actual SRT content
    const subRes = await req(subStream!.DeliveryUrl!);
    expect(subRes.status).toBe(200);
    expect(await subRes.text()).toContain('你好，盗梦空间');

    // 7. Multi-user playback progress isolation (Resume + NextUp + auto-played >= 90%)
    // Alice watches Inception to 30%
    await req('/Sessions/Playing/Progress', {
      method: 'POST',
      headers: { ...aliceHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ItemId: inception.Id,
        PositionTicks: Math.floor(inception.RunTimeTicks * 0.3),
      }),
    });

    const aliceResume = (await (
      await req(`/Users/${aliceCreated.id}/Items/Resume`, { headers: aliceHeader })
    ).json()) as { Items: Array<{ Id: string }> };
    expect(aliceResume.Items.map((i) => i.Id)).toEqual([inception.Id]);

    const bobResume = (await (
      await req(`/Users/${bobCreated.id}/Items/Resume`, { headers: bobHeader })
    ).json()) as { Items: Array<{ Id: string }> };
    expect(bobResume.Items).toHaveLength(0);

    // Alice browses Breaking Bad seasons & episodes
    const seriesList = (await (
      await req(`/Users/${aliceCreated.id}/Items?ParentId=${showsLib.id}&IncludeItemTypes=Series`, {
        headers: aliceHeader,
      })
    ).json()) as { Items: Array<{ Id: string; Name: string }> };
    const bb = seriesList.Items[0]!;
    expect(bb.Name).toBe('绝命毒师');

    // Bob should be forbidden from accessing Breaking Bad
    const bobForbidden = await req(`/Shows/${bb.Id}/Seasons`, { headers: bobHeader });
    expect(bobForbidden.status).toBe(403);

    const episodesRes = (await (
      await req(`/Shows/${bb.Id}/Episodes`, { headers: aliceHeader })
    ).json()) as { Items: Array<{ Id: string; IndexNumber: number; RunTimeTicks: number }> };
    expect(episodesRes.Items).toHaveLength(2);
    const ep1 = episodesRes.Items[0]!;
    const ep2 = episodesRes.Items[1]!;

    // Alice finishes S01E01 (95% -> Stopped -> auto-marked Played -> S01E02 appears in NextUp)
    await req('/Sessions/Playing/Stopped', {
      method: 'POST',
      headers: { ...aliceHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ItemId: ep1.Id,
        PositionTicks: Math.floor(ep1.RunTimeTicks * 0.95),
      }),
    });

    const ep1Detail = (await (
      await req(`/Users/${aliceCreated.id}/Items/${ep1.Id}`, { headers: aliceHeader })
    ).json()) as { UserData: { Played: boolean; PlaybackPositionTicks: number } };
    expect(ep1Detail.UserData.Played).toBe(true);
    expect(ep1Detail.UserData.PlaybackPositionTicks).toBe(0);

    const aliceNextUp = (await (
      await req('/Shows/NextUp', { headers: aliceHeader })
    ).json()) as { Items: Array<{ Id: string; IndexNumber: number }> };
    expect(aliceNextUp.Items).toHaveLength(1);
    expect(aliceNextUp.Items[0]!.Id).toBe(ep2.Id);

    // 8. File deletion + incremental sync turns the movie virtual, so clients no longer list it
    await mockStorage.deleteFile('f-inception');
    const sync2 = (await (
      await req('/api/admin/sync', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ storageId: 'mock-drive' }),
      })
    ).json()) as { results: Array<{ deleted: number }> };
    expect(sync2.results[0]!.deleted).toBe(1);

    const afterDel = (await (
      await req(`/Users/${aliceCreated.id}/Items?ParentId=${moviesLib.id}&IncludeItemTypes=Movie`, {
        headers: aliceHeader,
      })
    ).json()) as { Items: unknown[] };
    expect(afterDel.Items).toHaveLength(0);
  });

  it('supports case-insensitive Jellyfin routes and Desktop/Web startup endpoints', async () => {
    const { req } = createTestEnv();

    // Create a user
    await req('/api/admin/users', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer test-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'webuser', password: 'pw', isAdmin: false }),
    });

    // Lowercase public endpoints
    const pubLower = await req('/system/info/public');
    expect(pubLower.status).toBe(200);
    expect(((await pubLower.json()) as { ServerName: string }).ServerName).toBe('Airfin Test');

    const usersPub = await req('/users/public');
    expect(usersPub.status).toBe(200);
    expect(await usersPub.json()).toEqual([]);

    const branding = await req('/Branding/Configuration');
    expect(branding.status).toBe(200);
    expect(await branding.json()).toEqual({
      LoginDisclaimer: '',
      CustomCss: '',
      SplashscreenEnabled: false,
    });

    const qc = await req('/quickconnect/enabled');
    expect(qc.status).toBe(200);
    expect(await qc.json()).toBe(false);

    // Lowercase AuthenticateByName
    const authRes = await req('/users/authenticatebyname', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Username: 'webuser', Pw: 'pw' }),
    });
    expect(authRes.status).toBe(200);
    const { AccessToken } = (await authRes.json()) as { AccessToken: string };

    const headers = { 'X-Emby-Token': AccessToken };

    // DisplayPreferences GET & POST
    const dpGet = await req('/DisplayPreferences/usersettings?client=emby', { headers });
    expect(dpGet.status).toBe(200);
    expect(((await dpGet.json()) as { Id: string }).Id).toBe('usersettings');

    const dpPost = await req('/displaypreferences/usersettings', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ Id: 'usersettings' }),
    });
    expect(dpPost.status).toBe(204);

    // Sessions/Capabilities/Full
    const capRes = await req('/Sessions/Capabilities/Full', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ PlayableMediaTypes: ['Video'] }),
    });
    expect(capRes.status).toBe(204);
  });

  it('syncs multi-library shared storageId by libraryId without deleting sibling library items', async () => {
    const { req, mockStorage } = createTestEnv();
    const adminHeaders = {
      Authorization: 'Bearer test-admin-token',
      'Content-Type': 'application/json',
    };

    const moviesLib = (
      (await (
        await req('/api/admin/libraries', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            name: 'Movies',
            collectionType: 'movies',
            storageId: 'mock-drive',
            rootFolderId: 'Movies',
          }),
        })
      ).json()) as { library: { id: string } }
    ).library;

    const showsLib = (
      (await (
        await req('/api/admin/libraries', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            name: 'Shows',
            collectionType: 'tvshows',
            storageId: 'mock-drive',
            rootFolderId: 'Shows',
          }),
        })
      ).json()) as { library: { id: string } }
    ).library;

    await req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'u', password: 'p', isAdmin: true }),
    });
    const auth = (await (
      await req('/users/authenticatebyname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'u', Pw: 'p' }),
      })
    ).json()) as { AccessToken: string; User: { Id: string } };
    const h = { 'X-Emby-Token': auth.AccessToken };

    // Initial files in both libraries
    await mockStorage.upsertFile({ remoteId: 'm1', path: 'Movies/Dune (2021).mkv' });
    await mockStorage.upsertFile({ remoteId: 's1', path: 'Shows/Dark (2017)/Season 01/S01E01.mkv' });

    // Trigger sync with only moviesLib.id -> must sync both libraries sharing mock-drive cleanly
    const sync1 = await req('/api/admin/sync', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ libraryId: moviesLib.id }),
    });
    expect(sync1.status).toBe(200);

    // Add a new episode in Shows, then sync again with moviesLib.id -> Shows episode is added, not skipped or deleted
    await mockStorage.upsertFile({ remoteId: 's2', path: 'Shows/Dark (2017)/Season 01/S01E02.mkv' });
    const sync2 = await req('/api/admin/sync', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ libraryId: moviesLib.id }),
    });
    expect(sync2.status).toBe(200);

    const movies = (await (
      await req(`/users/${auth.User.Id}/items?ParentId=${moviesLib.id}&IncludeItemTypes=Movie`, {
        headers: h,
      })
    ).json()) as { TotalRecordCount: number };
    expect(movies.TotalRecordCount).toBe(1);

    const episodes = (await (
      await req(`/users/${auth.User.Id}/items?ParentId=${showsLib.id}&IncludeItemTypes=Episode&Recursive=true`, {
        headers: h,
      })
    ).json()) as { TotalRecordCount: number };
    expect(episodes.TotalRecordCount).toBe(2);
  });

  it('announces itself under the product name a Jellyfin client checks [spec: clients-1]', async () => {
    const { req } = createTestEnv();
    const adminHeaders = {
      Authorization: 'Bearer test-admin-token',
      'Content-Type': 'application/json',
    };

    const publicInfo = (await (await req('/System/Info/Public')).json()) as {
      ProductName: string;
      ServerName: string;
    };
    expect(publicInfo).toMatchObject({ ProductName: 'Jellyfin Server', ServerName: 'Airfin Test' });

    await req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'prober', password: 'pw', isAdmin: false }),
    });
    const auth = (await (
      await req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Username: 'prober', Pw: 'pw' }),
      })
    ).json()) as { AccessToken: string };

    const signedInInfo = (await (
      await req('/System/Info', { headers: { 'X-Emby-Token': auth.AccessToken } })
    ).json()) as { ProductName: string };
    expect(signedInInfo.ProductName).toBe('Jellyfin Server');
  });
});
