import { describe, expect, it } from 'vitest';
import { parseM3u } from '../src/livetv/m3u';
import { parseXmltv } from '../src/livetv/xmltv';
import { createTestEnv } from './helpers/test-env';

function formatXmltvUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())} +0000`
  );
}

describe('Live TV (M3U + XMLTV + 302 DirectPlay)', () => {
  it('parses M3U playlists and XMLTV programs accurately', () => {
    const m3u = `#EXTM3U url-tvg="https://epg.example.test/guide.xml"
#EXTINF:-1 tvg-id="cctv1" tvg-chno="1" tvg-logo="https://img.example.test/cctv1.png" group-title="央视",CCTV-1 综合
#EXTVLCOPT:http-user-agent=VLC
https://live.example.test/cctv1/index.m3u8
#EXTINF:-1 tvg-id="hbo" group-title="Movies",HBO HD
https://live.example.test/hbo/index.m3u8`;

    const parsed = parseM3u(m3u);
    expect(parsed.epgUrls).toEqual(['https://epg.example.test/guide.xml']);
    expect(parsed.channels).toHaveLength(2);
    expect(parsed.channels[0]).toMatchObject({
      tvgId: 'cctv1',
      number: '1',
      name: 'CCTV-1 综合',
      groupName: '央视',
      logoUrl: 'https://img.example.test/cctv1.png',
      streamUrl: 'https://live.example.test/cctv1/index.m3u8',
    });

    const now = Date.now();
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <programme start="${formatXmltvUtc(new Date(now - 600_000))}" stop="${formatXmltvUtc(new Date(now + 1_800_000))}" channel="cctv1">
    <title lang="zh">新闻联播 &amp; 焦点访谈</title>
    <desc>晚间新闻节目</desc>
    <category>新闻</category>
  </programme>
  <programme start="${formatXmltvUtc(new Date(now - 600_000))}" stop="${formatXmltvUtc(new Date(now + 1_800_000))}" channel="other-channel">
    <title>Ignored Channel</title>
  </programme>
</tv>`;

    const programs = parseXmltv(xml, { allowedTvgIds: new Set(['cctv1']) });
    expect(programs).toHaveLength(1);
    expect(programs[0]!.title).toBe('新闻联播 & 焦点访谈');
    expect(programs[0]!.category).toBe('新闻');
  });

  it('supports adding M3U tuner + XMLTV guide via Jellyfin Dashboard routes and 302 live playback', async () => {
    const now = Date.now();
    const m3uBody = `#EXTM3U
#EXTINF:-1 tvg-id="cctv1" tvg-chno="1" tvg-logo="https://img.example.test/cctv1.png" group-title="央视",CCTV-1 综合
https://live.example.test/cctv1/index.m3u8
#EXTINF:-1 tvg-id="cctv5" tvg-chno="5" group-title="体育",CCTV-5 体育
https://live.example.test/cctv5/index.m3u8`;

    const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <programme start="${formatXmltvUtc(new Date(now - 900_000))}" stop="${formatXmltvUtc(new Date(now + 1_800_000))}" channel="cctv1">
    <title>新闻联播</title>
    <desc>每日新闻播报</desc>
    <category>新闻</category>
  </programme>
</tv>`;

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://iptv.example.test/list.m3u') {
        return new Response(m3uBody, { status: 200 });
      }
      if (url === 'https://epg.example.test/guide.xml') {
        return new Response(xmlBody, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    };

    const t = createTestEnv({ fetchFn: mockFetch });
    const adminHeaders = {
      Authorization: `Bearer ${t.env.ADMIN_TOKEN}`,
      'Content-Type': 'application/json',
    };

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
          'X-Emby-Authorization': 'MediaBrowser Client="VidHub", Device="TV", DeviceId="tv1", Version="1.0"',
        },
        body: JSON.stringify({ Username: 'admin', Pw: 'pw' }),
      })
    ).json()) as { AccessToken: string; User: { Id: string } };
    const jfHeaders = { 'X-Emby-Token': auth.AccessToken, 'Content-Type': 'application/json' };

    // 1. Add M3U Tuner via native Jellyfin Dashboard route
    const tunerRes = await t.req('/LiveTv/TunerHosts', {
      method: 'POST',
      headers: jfHeaders,
      body: JSON.stringify({
        Type: 'm3u',
        Url: 'https://iptv.example.test/list.m3u',
        FriendlyName: 'My IPTV',
      }),
    });
    expect(tunerRes.status).toBe(200);
    const tuner = (await tunerRes.json()) as { Id: string; Url: string };
    expect(tuner.Url).toBe('https://iptv.example.test/list.m3u');

    // 2. Add XMLTV Listing Provider via native Jellyfin Dashboard route
    const epgRes = await t.req('/LiveTv/ListingProviders', {
      method: 'POST',
      headers: jfHeaders,
      body: JSON.stringify({
        Type: 'xmltv',
        Path: 'https://epg.example.test/guide.xml',
      }),
    });
    expect(epgRes.status).toBe(200);
    const provider = (await epgRes.json()) as { Id: string };

    // 3. Verify /System/Configuration/livetv reflects both sources
    const cfgRes = await t.req('/System/Configuration/livetv', { headers: jfHeaders });
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as {
      TunerHosts: Array<{ Id: string }>;
      ListingProviders: Array<{ Id: string }>;
    };
    expect(cfg.TunerHosts).toHaveLength(1);
    expect(cfg.ListingProviders).toHaveLength(1);

    // 4. Verify Live TV appears in /Users/:id/Views
    const views = (await (
      await t.req(`/Users/${auth.User.Id}/Views`, { headers: jfHeaders })
    ).json()) as { Items: Array<{ CollectionType: string }> };
    expect(views.Items.some((v) => v.CollectionType === 'livetv')).toBe(true);

    // 5. Verify /LiveTv/Channels returns channels with CurrentProgram & logo tag
    const chRes = await t.req('/LiveTv/Channels', { headers: jfHeaders });
    expect(chRes.status).toBe(200);
    const chData = (await chRes.json()) as {
      Items: Array<{
        Id: string;
        Name: string;
        Number: string;
        ImageTags: Record<string, string>;
        CurrentProgram?: { Name: string };
      }>;
    };
    expect(chData.Items).toHaveLength(2);
    const cctv1 = chData.Items[0]!;
    expect(cctv1.Name).toBe('CCTV-1 综合');
    expect(cctv1.Number).toBe('1');
    expect(cctv1.ImageTags.Primary).toBe('logo');
    expect(cctv1.CurrentProgram?.Name).toBe('新闻联播');

    // 6. Verify logo 302 redirect, PlaybackInfo, and 302 live stream redirect
    const logoRes = await t.req(`/Items/${cctv1.Id}/Images/Primary`);
    expect(logoRes.status).toBe(302);
    expect(logoRes.headers.get('Location')).toBe('https://img.example.test/cctv1.png');

    const pbRes = await t.req(`/Items/${cctv1.Id}/PlaybackInfo`, {
      method: 'POST',
      headers: jfHeaders,
      body: JSON.stringify({}),
    });
    expect(pbRes.status).toBe(200);
    const pb = (await pbRes.json()) as {
      MediaSources: Array<{ Path: string; IsInfiniteStream: boolean; SupportsDirectPlay: boolean }>;
    };
    expect(pb.MediaSources[0]!.Path).toBe('https://live.example.test/cctv1/index.m3u8');
    expect(pb.MediaSources[0]!.IsInfiniteStream).toBe(true);

    const streamRes = await t.req(`/Videos/${cctv1.Id}/live.m3u8`);
    expect(streamRes.status).toBe(302);
    expect(streamRes.headers.get('Location')).toBe('https://live.example.test/cctv1/index.m3u8');

    // 7. Verify /LiveTv/Programs and channel favoriting
    const progsRes = await t.req(`/LiveTv/Programs?ChannelIds=${cctv1.Id}&IsAiring=true`, {
      headers: jfHeaders,
    });
    const progs = (await progsRes.json()) as { Items: Array<{ Name: string }> };
    expect(progs.Items.map((p) => p.Name)).toEqual(['新闻联播']);

    const favRes = await t.req(`/Users/${auth.User.Id}/FavoriteItems/${cctv1.Id}`, {
      method: 'POST',
      headers: jfHeaders,
    });
    expect(favRes.status).toBe(200);

    const favChs = (await (
      await t.req('/LiveTv/Channels?IsFavorite=true', { headers: jfHeaders })
    ).json()) as { Items: Array<{ Id: string }> };
    expect(favChs.Items.map((c) => c.Id)).toEqual([cctv1.Id]);

    // 7b. Verify Live TV group-title filters (/Items/Filters2 & /LiveTv/Channels?Genres/Tags)
    const filtersRes = await t.req('/Items/Filters2?ParentId=virtual-livetv', { headers: jfHeaders });
    expect(filtersRes.status).toBe(200);
    const filtersData = (await filtersRes.json()) as { Genres: string[]; Tags: string[] };
    expect(filtersData.Genres).toEqual(['体育', '央视']);
    expect(filtersData.Tags).toEqual(['体育', '央视']);

    const sportsRes = await t.req('/LiveTv/Channels?Tags=体育', { headers: jfHeaders });
    const sports = (await sportsRes.json()) as { Items: Array<{ Name: string }> };
    expect(sports.Items.map((c) => c.Name)).toEqual(['CCTV-5 体育']);

    // 8. Delete Tuner & Listing Provider -> cascades channels & programs
    expect(
      (await t.req(`/LiveTv/TunerHosts?id=${tuner.Id}`, { method: 'DELETE', headers: jfHeaders }))
        .status,
    ).toBe(204);
    expect(
      (
        await t.req(`/LiveTv/ListingProviders?id=${provider.Id}`, {
          method: 'DELETE',
          headers: jfHeaders,
        })
      ).status,
    ).toBe(204);

    const afterChs = (await (await t.req('/LiveTv/Channels', { headers: jfHeaders })).json()) as {
      Items: unknown[];
    };
    expect(afterChs.Items).toHaveLength(0);
  });
});
