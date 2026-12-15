# Airfin

## Handbook

Types: cf-workers

Stage: live

Facts: `master` is the production branch for the `airfin` Worker at `https://airfin.tftt.cc`. Cloudflare Workers Builds runs `pnpm build` and deploys to the production D1 `airfin-db`. GitHub Actions runs the `gate` job. The core is published as `@tftt/airfin-core`.

Preview: The Cloudflare bot posts a URL for each PR preview. Previews share D1 `airfin-preview`, a separate KV namespace, and the `airfin-preview-music` R2 fixture bucket. Workers Builds applies the preview D1 migrations and seeds the `Preview Music` library. See [Preview music checks](README.md#preview-music-checks).

Exceptions: None recorded.
