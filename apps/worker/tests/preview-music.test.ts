import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createTestEnv } from './helpers/test-env';
import manifest from '../fixtures/preview-music/manifest.json';

const fixtures = new URL('../fixtures/preview-music/', import.meta.url);
const origin = 'https://preview-fixtures.test';

it('scans and plays the preview music library [spec: preview-music/scan-and-play]', async () => {
  const { env, sqlite } = createTestEnv();
  const app = createApp();
  const req = (path: string, init?: RequestInit) => app.fetch(new Request(`https://airfin.test${path}`, init), env);
  delete env.STORAGE_CONFIG;
  expect(await (await req('/api/setup/status')).json()).toMatchObject({ storageCount: 0, libraryCount: 0 });

  const seed = readFileSync(new URL('seed.sql', fixtures), 'utf8');
  sqlite.exec(seed);
  sqlite.exec(seed);
  env.PREVIEW_MUSIC_ORIGIN = origin;
  expect(await (await req('/api/setup/status')).json()).toMatchObject({ storageCount: 1, libraryCount: 1 });

  const objects = new Map(manifest.tracks.map((track) => [
    `${origin}/${manifest.version}-${track.name}`,
    { audio: readFileSync(new URL(track.name, fixtures)), mimeType: track.mimeType },
  ]));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const object = objects.get(url);
    if (!object) return new Response(null, { status: 404 });
    const range = new Headers(init?.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/);
    if (!range) return new Response(new Uint8Array(object.audio));
    const start = Number(range[1]);
    const end = Number(range[2]);
    return new Response(new Uint8Array(object.audio.subarray(start, end + 1)), {
      status: 206,
      headers: {
        'Content-Type': object.mimeType,
        'Content-Range': `bytes ${start}-${end}/${object.audio.length}`,
      },
    });
  });

  try {
    const signup = await req('/api/setup/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'fixture-test', password: 'fixture-test' }),
    });
    expect(signup.status).toBe(201);
    const { token } = await signup.json() as { token: string };
    const headers = { 'X-Emby-Token': token, 'Content-Type': 'application/json' };
    const scan = await req('/api/admin/sync', {
      method: 'POST', headers, body: JSON.stringify({ storageId: 'preview-music' }),
    });
    expect(await scan.json()).toMatchObject({ results: [{ added: 3, errors: [] }] });
    const listed = await req('/Items?Recursive=true&IncludeItemTypes=Audio', { headers });
    expect(listed.status).toBe(200);
    const { Items: tracks } = await listed.json() as {
      Items: Array<{ Id: string; Name: string; Artists: string[]; Album: string; RunTimeTicks: number }>;
    };
    expect(tracks).toHaveLength(3);
    for (const [index, track] of manifest.tracks.entries()) {
      const title = track.name.split('.')[0];
      const item = tracks.find((candidate) => candidate.Name === title);
      expect(item).toMatchObject({ Artists: ['Airfin Fixture'], Album: 'Preview Signals' });
      // A duration counted in MP3 frames includes the encoder's delay and padding.
      expect(Math.abs(item!.RunTimeTicks / 10_000_000 - (index + 2))).toBeLessThan(0.1);
      const stream = await req(`/Audio/${item!.Id}/stream`, { headers: { ...headers, Range: 'bytes=0-31' } });
      expect(stream.status).toBe(206);
      expect(stream.headers.get('Content-Range')).toBe(`bytes 0-31/${track.size}`);
      expect(Buffer.from(await stream.arrayBuffer())).toEqual(readFileSync(new URL(track.name, fixtures)).subarray(0, 32));
    }
  } finally {
    vi.unstubAllGlobals();
    sqlite.close();
  }
});
