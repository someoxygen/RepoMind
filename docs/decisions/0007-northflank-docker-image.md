# ADR-0007: Web on Northflank Sandbox as one Docker image; Vercel dropped

- Status: Accepted
- Date: 2027-01-01
- Amends: plan rev. 3 §10 (hosting), §8.1 (region check), §8.3 (client IP)

## Decision
- The web server runs as one always-on container on Northflank Sandbox (free, Frankfurt). The image is Next.js `output: "standalone"` on `node:26-trixie-slim` (pinned by digest), `linux/amd64`, non-root. Neon Free (Frankfurt) stays the database; the worker stays local. Vercel is not used.
- The image sets `DEPLOY_ENV=production`; `docker/start.mjs` refuses any value but `production` or `test`. Production rules live in `src/infrastructure/config/env.ts` (no separate build-time check). `DEPLOY_ENV=test` runs the same image against a local database with the fake LLM, for measurements only; production rules get no exceptions.
- The image is built only by the manual `Image` workflow on `main`, after a green CI run for the same commit, and pushed to GHCR as `ghcr.io/someoxygen/repomind:<sha>` (no `latest`). Only that workflow has `packages: write`; third-party actions are pinned to commit SHAs. Northflank runs a fixed SHA tag with automatic deployment off.
- No secret and no `PUBLIC_BASE_URL` enters the image; all settings are runtime variables. With `LIVE_ASK_ENABLED=false` production needs no provider key; `POST /api/repositories` builds no providers when indexing is disabled (demo repositories are still found).
- Region: there is no country header on Northflank. Live `REGION_CHECK=strict` (everyone gets saved answers) and `LIVE_ASK_ENABLED=true` is rejected in production. No GeoIP for now. `header` mode (`x-test-country`) exists for tests and is rejected in production.
- Client IP: only `X-Envoy-External-Address` (`TRUSTED_PROXY=northflank`); `X-Forwarded-For` is never read.
- `/api/health` never touches the database. Neon must be able to sleep (100 CU-hours a month): no periodic queries; the web pool holds at most 3 connections and closes idle ones after 60 s.
- Data cache instead of page cache (pages are dynamic because of the per-request CSP nonce; `"use cache"` would need `cacheComponents`/PPR, which conflicts with the route settings and the nonce): a bounded in-memory LRU + TTL in the data layer (`src/infrastructure/cache`, `src/modules/reads`), on only when `DEPLOY_ENV` is set. Single flight per key; stale values are served at once and refreshed in the background, and a failed refresh keeps them; errors, not-found results and snapshots that are not ready are never cached. The three demo snapshots are loaded once at start-up in the background; a database that does not answer does not stop the server.
- Reads (never writes) retry connection errors twice (0.5 s, 2 s) within 15 s in total.

## Rationale
Vercel's country header could not be verified against spoofing, and a long-lived process on a free always-on container lets a memory cache keep the demo pages off the database, so Neon sleeps between visits. Measured locally at 512 MB / 0.2 CPU: about 70 MB idle after the warm-up and about 120 MB under 10 parallel clients (`pnpm image:test`).

## Consequences
- No live answers until a country source exists (GeoIP database or a proxy header) and is verified.
- One container: a restart loses the cache; the warm-up refills it in about 3 s.
- `vercel.json`, `deploy:check` and `vercel-build` are removed. Commit 69239ba (the Vercel deploy guide) stays in history; `docs/deploy.md` is rewritten for Northflank.
