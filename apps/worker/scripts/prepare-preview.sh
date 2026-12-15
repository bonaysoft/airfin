#!/usr/bin/env bash
set -euo pipefail

if [[ "${WORKERS_CI:-}" != 1 || "${WORKERS_CI_BRANCH:?}" == master ]]; then
  exit 0
fi

preview_config=wrangler.preview-migrations.json

wrangler d1 migrations apply PREVIEW_DB --remote --config "$preview_config"
wrangler d1 execute PREVIEW_DB --remote --config "$preview_config" --file fixtures/preview-music/seed.sql
mkdir -p ../../.wrangler/deploy
printf '%s\n' '{"configPath":"../../apps/worker/wrangler.toml"}' > ../../.wrangler/deploy/config.json
