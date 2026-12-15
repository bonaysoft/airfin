import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fixtures = new URL('../fixtures/preview-music/', import.meta.url);
const { version, tracks } = JSON.parse(readFileSync(new URL('manifest.json', fixtures), 'utf8'));
const bucket = 'airfin-preview-music';

for (const track of tracks) {
  const file = fileURLToPath(new URL(track.name, fixtures));
  if (readFileSync(file).length !== track.size) throw new Error(`Wrong size for ${track.name}`);
  execFileSync('realmroot', [
    'exec', 'cloudflare', '--', 'wrangler', 'r2', 'object', 'put', `${bucket}/${version}-${track.name}`,
    '--file', file, '--content-type', track.mimeType, '--remote',
  ], { stdio: 'inherit' });
}
