import { describe, expect, it } from 'vitest';
import { createTestEnv } from './helpers/test-env';

function createMockTmdbFetch(): typeof fetch {
  return async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const path = url.pathname;

    if (path.endsWith('/search/movie')) {
      const q = (url.searchParams.get('query') || '').toLowerCase();
      if (q.includes('frozen 2') || q.includes('frozen ii')) {
        return new Response(
          JSON.stringify({ results: [{ id: 330457, title: 'Frozen 2', release_date: '2019-11-20' }] }),
          { status: 200 },
        );
      }
      if (q.includes('frozen')) {
        return new Response(
          JSON.stringify({ results: [{ id: 109445, title: 'Frozen', release_date: '2013-11-27' }] }),
          { status: 200 },
        );
      }
      if (q.includes('inception')) {
        return new Response(
          JSON.stringify({ results: [{ id: 27205, title: 'Inception', release_date: '2010-07-16' }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }

    if (path.endsWith('/movie/109445')) {
      return new Response(
        JSON.stringify({
          id: 109445,
          title: '冰雪奇缘',
          original_title: 'Frozen',
          release_date: '2013-11-27',
          vote_average: 7.3,
          poster_path: '/frozen1-poster.jpg',
          backdrop_path: '/frozen1-backdrop.jpg',
          belongs_to_collection: {
            id: 386382,
            name: '冰雪奇缘（系列）',
            poster_path: '/frozen-col-poster.jpg',
            backdrop_path: '/frozen-col-backdrop.jpg',
          },
          genres: [{ name: '动画' }],
          production_companies: [],
          credits: { cast: [], crew: [] },
        }),
        { status: 200 },
      );
    }

    if (path.endsWith('/movie/330457')) {
      return new Response(
        JSON.stringify({
          id: 330457,
          title: '冰雪奇缘2',
          original_title: 'Frozen II',
          release_date: '2019-11-20',
          vote_average: 7.2,
          poster_path: '/frozen2-poster.jpg',
          backdrop_path: '/frozen2-backdrop.jpg',
          belongs_to_collection: {
            id: 386382,
            name: '冰雪奇缘（系列）',
            poster_path: '/frozen-col-poster.jpg',
            backdrop_path: '/frozen-col-backdrop.jpg',
          },
          genres: [{ name: '动画' }],
          production_companies: [],
          credits: { cast: [], crew: [] },
        }),
        { status: 200 },
      );
    }

    if (path.endsWith('/movie/27205')) {
      return new Response(
        JSON.stringify({
          id: 27205,
          title: '盗梦空间',
          original_title: 'Inception',
          release_date: '2010-07-16',
          vote_average: 8.4,
          poster_path: '/inception-poster.jpg',
          backdrop_path: '/inception-backdrop.jpg',
          belongs_to_collection: null,
          genres: [{ name: '科幻' }],
          production_companies: [],
          credits: {
            cast: [{ id: 6193, name: 'Leonardo DiCaprio', character: 'Cobb', profile_path: '/leo.jpg' }],
            crew: [],
          },
        }),
        { status: 200 },
      );
    }

    if (path.endsWith('/collection/386382')) {
      return new Response(
        JSON.stringify({
          id: 386382,
          name: '冰雪奇缘（系列）',
          overview: '迪士尼冰雪奇缘动画电影系列',
          poster_path: '/frozen-col-poster.jpg',
          backdrop_path: '/frozen-col-backdrop.jpg',
        }),
        { status: 200 },
      );
    }

    return new Response(JSON.stringify({}), { status: 404 });
  };
}

describe('Built-in Plugins, Auto Collections & Playlists', () => {
  it('auto-maintains TMDB collections via tmdb-boxsets plugin and exposes views, images, sorting, and permissions', async () => {
    const t = createTestEnv({
      tmdbApiKey: 'test-tmdb-key',
      fetchFn: createMockTmdbFetch(),
    });

    const adminHeaders = {
      Authorization: `Bearer ${t.env.ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // 1. Create movies library + two users (admin + regular user)
    const libRes = await t.req('/api/admin/libraries', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Movies',
        collectionType: 'movies',
        storageId: 'mock-drive',
        rootFolderId: 'Movies',
      }),
    });
    expect(libRes.status).toBe(201);

    await t.req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'alice', password: 'pw1', isAdmin: true }),
    });
    await t.req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'bob', password: 'pw2', isAdmin: false }),
    });

    const login = async (username: string, pw: string) => {
      const res = await t.req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Emby-Authorization': 'MediaBrowser Client="Test", Device="Test", DeviceId="d1", Version="1.0"',
        },
        body: JSON.stringify({ Username: username, Pw: pw }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { AccessToken: string; User: { Id: string } };
    };

    const alice = await login('alice', 'pw1');
    const bob = await login('bob', 'pw2');
    const aliceHeaders = { 'X-Emby-Token': alice.AccessToken, 'Content-Type': 'application/json' };
    const bobHeaders = { 'X-Emby-Token': bob.AccessToken, 'Content-Type': 'application/json' };

    // 2. Check built-in plugins via Admin API & Jellyfin /Plugins
    const pluginsRes = await t.req('/api/admin/plugins', { headers: adminHeaders });
    expect(pluginsRes.status).toBe(200);
    const pluginsData = (await pluginsRes.json()) as {
      plugins: Array<{ id: string; enabled: boolean; config: { minMovies: number } }>;
    };
    expect(pluginsData.plugins.some((p) => p.id === 'tmdb-boxsets' && p.enabled && p.config.minMovies === 2)).toBe(true);

    const jfPluginsRes = await t.req('/Plugins', { headers: aliceHeaders });
    expect(jfPluginsRes.status).toBe(200);
    const jfPlugins = (await jfPluginsRes.json()) as Array<{ Id: string; Status: string }>;
    expect(jfPlugins.some((p) => p.Id === 'tmdb-boxsets' && p.Status === 'Active')).toBe(true);

    // 3. Seed Frozen 2 (2019), Frozen (2013), Inception (2010) and sync
    await t.mockStorage.upsertFile({
      remoteId: 'f2',
      path: 'Movies/Frozen 2 (2019)/Frozen 2 (2019).mkv',
      size: 1000,
    });
    await t.mockStorage.upsertFile({
      remoteId: 'f1',
      path: 'Movies/Frozen (2013)/Frozen (2013).mkv',
      size: 1000,
    });
    await t.mockStorage.upsertFile({
      remoteId: 'inc',
      path: 'Movies/Inception (2010)/Inception (2010).mkv',
      size: 1000,
    });

    const syncRes = await t.req('/api/admin/sync', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);

    // 4. Verify auto-created BoxSet appears in Views, Counts, and BoxSet query
    const viewsRes = await t.req(`/Users/${alice.User.Id}/Views`, { headers: aliceHeaders });
    const views = (await viewsRes.json()) as { Items: Array<{ Id: string; CollectionType: string }> };
    expect(views.Items.some((v) => v.CollectionType === 'boxsets')).toBe(true);

    const countsRes = await t.req('/Items/Counts', { headers: aliceHeaders });
    const counts = (await countsRes.json()) as { MovieCount: number; BoxSetCount: number };
    expect(counts.MovieCount).toBe(3);
    expect(counts.BoxSetCount).toBe(1);

    const boxSetsRes = await t.req(`/Users/${alice.User.Id}/Items?IncludeItemTypes=BoxSet`, {
      headers: aliceHeaders,
    });
    const boxSets = (await boxSetsRes.json()) as {
      Items: Array<{
        Id: string;
        Name: string;
        Overview?: string;
        ChildCount: number;
        ImageTags: Record<string, string>;
        BackdropImageTags: string[];
        ProviderIds: Record<string, string>;
      }>;
    };
    expect(boxSets.Items).toHaveLength(1);
    const frozenCol = boxSets.Items[0]!;
    expect(frozenCol.Name).toBe('冰雪奇缘（系列）');
    expect(frozenCol.Overview).toBe('迪士尼冰雪奇缘动画电影系列');
    expect(frozenCol.ChildCount).toBe(2);
    expect(frozenCol.ImageTags.Primary).toBe('frozen-col-poster');
    expect(frozenCol.BackdropImageTags).toEqual(['frozen-col-backdrop']);
    expect(frozenCol.ProviderIds.Tmdb).toBe('386382');

    // 5. Verify Collection cover image redirects 302 to TMDB CDN
    const imgRes = await t.req(`/Items/${frozenCol.Id}/Images/Primary`);
    expect(imgRes.status).toBe(302);
    expect(imgRes.headers.get('Location')).toContain('/frozen-col-poster.jpg');

    // 6. Verify items inside BoxSet are sorted chronologically by PremiereDate (2013 -> 2019)
    const colItemsRes = await t.req(`/Users/${alice.User.Id}/Items?ParentId=${frozenCol.Id}`, {
      headers: aliceHeaders,
    });
    const colItems = (await colItemsRes.json()) as { Items: Array<{ Id: string; Name: string }> };
    expect(colItems.Items.map((i) => i.Name)).toEqual(['冰雪奇缘', '冰雪奇缘2']);

    // 7. Create a manual BoxSet and a private Playlist for Alice
    const manualColRes = await t.req(`/Collections?Name=MyFavorites&Ids=${colItems.Items[0]!.Id}`, {
      method: 'POST',
      headers: aliceHeaders,
    });
    expect(manualColRes.status).toBe(200);
    const { Id: manualColId } = (await manualColRes.json()) as { Id: string };

    // Manual collection without its own poster falls back to first movie's poster
    const manualImgRes = await t.req(`/Items/${manualColId}/Images/Primary`);
    expect(manualImgRes.status).toBe(302);
    expect(manualImgRes.headers.get('Location')).toContain('/frozen1-poster.jpg');

    // Rename manual collection via POST /Items/:id
    const renameRes = await t.req(`/Items/${manualColId}`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ Name: 'My Renamed Favorites', Overview: 'Custom overview' }),
    });
    expect(renameRes.status).toBe(204);
    const detailRes = await t.req(`/Users/${alice.User.Id}/Items/${manualColId}`, {
      headers: aliceHeaders,
    });
    const detail = (await detailRes.json()) as { Name: string; Overview: string };
    expect(detail.Name).toBe('My Renamed Favorites');
    expect(detail.Overview).toBe('Custom overview');

    // Private Playlist for Alice: Bob (non-admin) cannot read or modify it
    const plRes = await t.req('/Playlists', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ Name: 'Alice Watchlist', Ids: [colItems.Items[0]!.Id] }),
    });
    expect(plRes.status).toBe(200);
    const { Id: playlistId } = (await plRes.json()) as { Id: string };

    const bobReadPl = await t.req(`/Playlists/${playlistId}/Items`, { headers: bobHeaders });
    expect(bobReadPl.status).toBe(403);

    // A playlist of films is a video playlist [spec: playlists-1]
    const plDetailRes = await t.req(`/Items/${playlistId}`, { headers: aliceHeaders });
    expect(((await plDetailRes.json()) as { MediaType?: string }).MediaType).toBe('Video');

    // Playlist cover image falls back to first movie poster
    const plImgRes = await t.req(`/Items/${playlistId}/Images/Primary`);
    expect(plImgRes.status).toBe(302);
    expect(plImgRes.headers.get('Location')).toContain('/frozen1-poster.jpg');

    // 8. Delete one Frozen movie -> auto BoxSet falls below minMovies (2) and is cleaned up,
    //    while manual BoxSet remains intact!
    await t.mockStorage.deleteFile('f2');
    await t.req('/api/admin/sync', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({}),
    });

    const afterBoxSetsRes = await t.req(`/Users/${alice.User.Id}/Items?IncludeItemTypes=BoxSet`, {
      headers: aliceHeaders,
    });
    const afterBoxSets = (await afterBoxSetsRes.json()) as { Items: Array<{ Id: string; Name: string }> };
    expect(afterBoxSets.Items.map((b) => b.Id)).toEqual([manualColId]);

    // 9. Native Jellyfin Plugin Enable / Disable / Configuration / ConfigurationPages
    const bobDisableRes = await t.req('/Plugins/tmdb-boxsets/1.0.0/Disable', {
      method: 'POST',
      headers: bobHeaders,
    });
    expect(bobDisableRes.status).toBe(403);

    const disableRes = await t.req('/Plugins/tmdb-boxsets/1.0.0/Disable', {
      method: 'POST',
      headers: aliceHeaders,
    });
    expect(disableRes.status).toBe(204);

    const afterDisable = (await (await t.req('/Plugins', { headers: aliceHeaders })).json()) as Array<{
      Id: string;
      Status: string;
    }>;
    expect(afterDisable.find((p) => p.Id === 'tmdb-boxsets')?.Status).toBe('Disabled');

    const enableRes = await t.req('/Plugins/tmdb-boxsets/1.0.0/Enable', {
      method: 'POST',
      headers: aliceHeaders,
    });
    expect(enableRes.status).toBe(204);

    const cfgUpdateRes = await t.req('/Plugins/tmdb-boxsets/Configuration', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ minMovies: 3 }),
    });
    expect(cfgUpdateRes.status).toBe(204);

    const cfgGetRes = await t.req('/Plugins/tmdb-boxsets/Configuration', { headers: aliceHeaders });
    expect(cfgGetRes.status).toBe(200);
    expect(await cfgGetRes.json()).toEqual({ minMovies: 3 });

    const cfgPagesRes = await t.req('/web/ConfigurationPages');
    expect(cfgPagesRes.status).toBe(200);
    const cfgPages = (await cfgPagesRes.json()) as Array<{ Name: string; PluginId: string }>;
    expect(cfgPages.some((p) => p.PluginId === 'tmdb-boxsets')).toBe(true);

    const cfgPageHtmlRes = await t.req('/web/ConfigurationPage?name=tmdb-boxsets');
    expect(cfgPageHtmlRes.status).toBe(200);
    expect(await cfgPageHtmlRes.text()).toContain('TMDb Box Sets');

    // 10. Uninstall plugin -> disappears from /Plugins, stays in /Packages Catalog -> Re-install
    const uninstallRes = await t.req('/Plugins/tmdb-boxsets/1.0.0', {
      method: 'DELETE',
      headers: aliceHeaders,
    });
    expect(uninstallRes.status).toBe(204);

    const afterUninstall = (await (await t.req('/Plugins', { headers: aliceHeaders })).json()) as Array<{
      Id: string;
    }>;
    expect(afterUninstall).toHaveLength(0);

    const catalogRes = await t.req('/Packages', { headers: aliceHeaders });
    expect(catalogRes.status).toBe(200);
    const catalog = (await catalogRes.json()) as Array<{ name: string; guid: string }>;
    expect(catalog.some((p) => p.guid === 'tmdb-boxsets')).toBe(true);

    const reinstallRes = await t.req('/Packages/Installed/TMDb%20Box%20Sets', {
      method: 'POST',
      headers: aliceHeaders,
    });
    expect(reinstallRes.status).toBe(204);

    const afterReinstall = (await (await t.req('/Plugins', { headers: aliceHeaders })).json()) as Array<{
      Id: string;
      Status: string;
    }>;
    expect(afterReinstall.some((p) => p.Id === 'tmdb-boxsets' && p.Status === 'Active')).toBe(true);
  });

  it('supports Smart Collections, Outbound Webhooks, Fanart.tv, Trakt Scrobble, Playback Reporting, and IntroDB plugins', async () => {
    const outboundCalls: Array<{ url: string; body?: unknown }> = [];
    const baseTmdbFetch = createMockTmdbFetch();

    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith('https://api.themoviedb.org/')) {
        return baseTmdbFetch(input, init);
      }
      if (urlStr.startsWith('https://webservice.fanart.tv/v3/movies/27205')) {
        return new Response(
          JSON.stringify({
            hdmovielogo: [{ url: 'https://assets.fanart.tv/inception-logo-zh.png', lang: 'zh', likes: '5' }],
          }),
          { status: 200 },
        );
      }
      if (urlStr.startsWith('https://api.introdb.app/segments')) {
        return new Response(
          JSON.stringify({
            intro: { start_sec: 15, end_sec: 95 },
            outro: { start_sec: 2400, end_sec: 2520 },
          }),
          { status: 200 },
        );
      }
      if (
        urlStr.startsWith('https://hooks.example.test/') ||
        urlStr.startsWith('https://api.trakt.tv/')
      ) {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        outboundCalls.push({ url: urlStr, body });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const t = createTestEnv({ tmdbApiKey: 'test-key', fetchFn: mockFetch });
    const adminHeaders = {
      Authorization: `Bearer ${t.env.ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // Setup movie + tv libraries & admin user
    await t.req('/api/admin/libraries', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'Movies',
        collectionType: 'movies',
        storageId: 'mock-drive',
        rootFolderId: 'Movies',
      }),
    });
    await t.req('/api/admin/libraries', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'TV',
        collectionType: 'tvshows',
        storageId: 'mock-drive',
        rootFolderId: 'TV',
      }),
    });
    await t.req('/api/admin/users', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ username: 'admin', password: 'pw', isAdmin: true }),
    });

    const auth = (await (
      await t.req('/Users/AuthenticateByName', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Emby-Authorization': 'MediaBrowser Client="VidHub", Device="iPad", DeviceId="d2", Version="1.0"',
        },
        body: JSON.stringify({ Username: 'admin', Pw: 'pw' }),
      })
    ).json()) as { AccessToken: string; User: { Id: string } };
    const userHeaders = { 'X-Emby-Token': auth.AccessToken, 'Content-Type': 'application/json' };

    // Catalog lists all 7 built-in plugins
    const catalog = (await (await t.req('/Packages', { headers: userHeaders })).json()) as Array<{
      guid: string;
    }>;
    expect(catalog.map((p) => p.guid).sort()).toEqual([
      'fanart-tv',
      'intro-skipper',
      'playback-reporting',
      'smart-collections',
      'tmdb-boxsets',
      'trakt-scrobble',
      'webhook-notifications',
    ]);

    // Install & configure all 6 new plugins via native Jellyfin routes
    for (const id of [
      'smart-collections',
      'webhook-notifications',
      'fanart-tv',
      'trakt-scrobble',
      'playback-reporting',
      'intro-skipper',
    ]) {
      const installRes = await t.req(`/Packages/Installed/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: userHeaders,
      });
      expect(installRes.status).toBe(204);
    }

    await t.req('/Plugins/smart-collections/Configuration', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ enableTopRated: true, minRating: 8.0, enableRecentAdded: true, recentDays: 30, genres: '科幻' }),
    });
    await t.req('/Plugins/webhook-notifications/Configuration', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({
        webhookUrl: 'https://hooks.example.test/airfin',
        notifyOnSync: true,
        notifyOnPlaybackStart: true,
        notifyOnPlaybackStop: true,
      }),
    });
    await t.req('/Plugins/fanart-tv/Configuration', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ apiKey: 'fanart-key', language: 'zh' }),
    });
    await t.req('/Plugins/trakt-scrobble/Configuration', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ clientId: 'trakt-client', accessToken: 'trakt-token', scrobbleMinProgress: 80 }),
    });
    await t.req('/Plugins/playback-reporting/Configuration', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ minDurationSeconds: 5 }),
    });

    // Sync a high-rated sci-fi movie (Inception, rating 8.4) + an episode
    await t.mockStorage.upsertFile({
      remoteId: 'inc1',
      path: 'Movies/Inception (2010)/Inception (2010).mkv',
      size: 1000,
    });
    await t.mockStorage.upsertFile({
      remoteId: 'ep1',
      path: 'TV/Test Show [tmdbid-1396]/Season 01/Test Show S01E01.mkv',
      size: 1000,
    });
    await t.req('/api/admin/sync', { method: 'POST', headers: adminHeaders, body: JSON.stringify({}) });

    // 1) Smart Collections created Top Rated + Recently Added + 科幻 genre collections
    const boxSets = (await (
      await t.req(`/Users/${auth.User.Id}/Items?IncludeItemTypes=BoxSet`, { headers: userHeaders })
    ).json()) as { Items: Array<{ Id: string; Name: string }> };
    expect(boxSets.Items.some((b) => b.Id === 'smart-top-rated')).toBe(true);
    expect(boxSets.Items.some((b) => b.Id === 'smart-recent-added')).toBe(true);
    expect(boxSets.Items.some((b) => b.Name.includes('科幻'))).toBe(true);

    // 2) Outbound Webhook fired on sync
    expect(outboundCalls.some((c) => c.url === 'https://hooks.example.test/airfin')).toBe(true);

    // Find Inception item ID & Episode item ID
    const moviesRes = (await (
      await t.req(`/Users/${auth.User.Id}/Items?IncludeItemTypes=Movie`, { headers: userHeaders })
    ).json()) as { Items: Array<{ Id: string; Name: string }> };
    const inceptionId = moviesRes.Items[0]!.Id;

    const epsRes = (await (
      await t.req(`/Users/${auth.User.Id}/Items?IncludeItemTypes=Episode&Recursive=true`, {
        headers: userHeaders,
      })
    ).json()) as { Items: Array<{ Id: string }> };
    const epId = epsRes.Items[0]!.Id;

    // 3) Fanart.tv Logo 302 redirect
    const logoRes = await t.req(`/Items/${inceptionId}/Images/Logo`);
    expect(logoRes.status).toBe(302);
    expect(logoRes.headers.get('Location')).toBe('https://assets.fanart.tv/inception-logo-zh.png');

    // 4) IntroDB MediaSegments on episode
    const segRes = await t.req(`/MediaSegments/${epId}`, { headers: userHeaders });
    expect(segRes.status).toBe(200);
    const segData = (await segRes.json()) as {
      Items: Array<{ Type: string; StartTicks: number; EndTicks: number }>;
    };
    expect(segData.Items).toHaveLength(2);
    expect(segData.Items[0]!.Type).toBe('Intro');
    expect(segData.Items[0]!.StartTicks).toBe(150_000_000);

    // 5) Playback start + stop triggers Trakt scrobble + Webhook + Playback Reporting
    await t.req('/Sessions/Playing', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ ItemId: inceptionId, PositionTicks: 0 }),
    });
    await t.req('/Sessions/Playing/Stopped', {
      method: 'POST',
      headers: userHeaders,
      body: JSON.stringify({ ItemId: inceptionId, PositionTicks: 65_000_000_000 }), // 6500s (~90%)
    });

    expect(outboundCalls.some((c) => c.url === 'https://api.trakt.tv/scrobble/start')).toBe(true);
    expect(outboundCalls.some((c) => c.url === 'https://api.trakt.tv/scrobble/stop')).toBe(true);

    const reportRes = await t.req('/api/admin/reports/playback', { headers: adminHeaders });
    expect(reportRes.status).toBe(200);
    const report = (await reportRes.json()) as {
      totalPlays: number;
      completedPlays: number;
      topItems: Array<{ itemId: string; plays: number }>;
    };
    expect(report.totalPlays).toBe(1);
    expect(report.completedPlays).toBe(1);
    expect(report.topItems[0]!.itemId).toBe(inceptionId);

    // 6) Favoriting a Collection (BoxSet) and a Person (Actor)
    const favBoxRes = await t.req(`/Users/${auth.User.Id}/FavoriteItems/smart-top-rated`, {
      method: 'POST',
      headers: userHeaders,
    });
    expect(favBoxRes.status).toBe(200);
    expect(((await favBoxRes.json()) as { IsFavorite: boolean }).IsFavorite).toBe(true);

    const favBoxesList = (await (
      await t.req(`/Users/${auth.User.Id}/Items?IncludeItemTypes=BoxSet&Filters=IsFavorite`, {
        headers: userHeaders,
      })
    ).json()) as { Items: Array<{ Id: string; UserData: { IsFavorite: boolean } }> };
    expect(favBoxesList.Items.map((b) => b.Id)).toEqual(['smart-top-rated']);
    expect(favBoxesList.Items[0]!.UserData.IsFavorite).toBe(true);

    // Before favoriting any person, /Persons?Filters=IsFavorite is empty
    const emptyFavPersons = (await (
      await t.req('/Persons?Filters=IsFavorite', { headers: userHeaders })
    ).json()) as { Items: Array<{ Id: string }> };
    expect(emptyFavPersons.Items).toHaveLength(0);

    // Favorite Leonardo DiCaprio (TMDB Person ID 6193)
    const favPersonRes = await t.req(`/Users/${auth.User.Id}/FavoriteItems/6193`, {
      method: 'POST',
      headers: userHeaders,
    });
    expect(favPersonRes.status).toBe(200);

    const favPersons = (await (
      await t.req('/Persons?Filters=IsFavorite', { headers: userHeaders })
    ).json()) as {
      Items: Array<{ Id: string; Name: string; ImageTags: Record<string, string>; UserData: { IsFavorite: boolean } }>;
    };
    expect(favPersons.Items).toHaveLength(1);
    expect(favPersons.Items[0]!.Id).toBe('6193');
    expect(favPersons.Items[0]!.ImageTags.Primary).toBe('leo');
    expect(favPersons.Items[0]!.UserData.IsFavorite).toBe(true);
  });
});
