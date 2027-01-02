# Deploying RepoMind (Northflank Sandbox + Neon Free, Frankfurt)

The live site serves the published demo repositories only. Indexing runs on your
machine (`pnpm worker`); the live database gets data from `pnpm demo:publish`,
one way, from your local database. Decision: [ADR-0007](decisions/0007-northflank-docker-image.md); plan: [`docs/plan.md`](plan.md) §10.

| Part | Where | Region |
|---|---|---|
| Web (Next.js standalone server, one always-on container) | Northflank Sandbox (free), Docker image from GHCR | Europe, Frankfurt |
| Database (PostgreSQL + pgvector) | Neon Free (≤ 700 MB used, 1 GB limit) | AWS Europe Central 1 (Frankfurt, `aws-eu-central-1`) |
| Worker and indexing | Your machine only | — |

Nothing in this guide deploys by itself:

- The image is built only by the **Image** workflow (`.github/workflows/image.yml`), started by hand on `main`. It refuses to run unless the CI workflow passed for the same commit, and it pushes `ghcr.io/someoxygen/repomind:<commit sha>`; there is no `latest` tag.
- The Northflank service uses an external image with a fixed SHA tag and has automatic deployment off: a push or a new image changes nothing until you pick the new tag.
- The image sets `DEPLOY_ENV=production`. At start-up the server checks the production rules (`src/infrastructure/config/env.ts`) and exits within a second if one is broken; an empty or unknown `DEPLOY_ENV` stops it even earlier (`docker/start.mjs`).

## 1. Neon

1. Create a project at <https://console.neon.tech>:
   - Region: **AWS Europe Central 1 (Frankfurt)**.
   - Postgres version: 17 (the local database runs `pgvector/pgvector:pg17`).
2. Copy two connection strings from **Connect**, both with `sslmode=require`:
   - **Direct** (host without `-pooler`): used only on your machine, for migrations and `demo:publish`.
   - **Pooled** (host ends in `-pooler`): used only by the live server (Northflank) as `DATABASE_URL`. The app connects with `prepare: false`, which PgBouncer transaction mode needs.
3. Put the direct one in your local `.env`, never in git and never on Northflank:

   ```bash
   NEON_DATABASE_URL=postgresql://...direct host.../neondb?sslmode=require
   ```

   No manual SQL is needed: the first migration runs `CREATE EXTENSION IF NOT EXISTS vector`.

## 2. Migrations and demo data (from your machine)

Both commands read the connection string from `.env` and never print it.

```bash
pnpm db:migrate:neon                 # applies drizzle/ to NEON_DATABASE_URL
pnpm demo:publish                    # dry run: what would be written, row counts, size estimate
pnpm demo:publish --confirm          # writes, in one transaction
pnpm demo:publish                    # again: every snapshot must say "unchanged"
```

What `demo:publish` does:

- **Source**: the latest `ready` snapshot of each demo repository (`honojs/hono`, `scrapy/scrapy`, `axios/axios`, `is_demo = true`) in `DATABASE_URL`.
- **Saved answers**: the approved ones in `evals/saved/` (`approved` date in `questions.json`). Each citation is checked against the snapshot's chunks before anything is written.
- **Before writing it stops when**:
  - the target's migrations differ from the source's;
  - a saved answer was written for another commit;
  - the estimated database size after the run is over 700 MB. A local trial with the current demo data: estimate 128.0 MB, actual 125.3 MB.
- **Natural keys**: repository by owner/name; snapshot by commit and index version. Snapshot ids stay the same as in your local database, so `/snapshots/<id>` links match.
- **Only changed parts are rewritten**, each compared by a digest: content (files, chunks, vectors, imports), analysis (summary, modules) and saved answers. A second run changes nothing.
- **Deleting**: other snapshots of a published repository in the target (an older commit, for example) are listed. They are deleted only with `--prune` (`pnpm demo:publish --prune --confirm`).


## 3. Secrets and settings

Only three values are secret, and the live site needs no provider key while `LIVE_ASK_ENABLED=false`: `GEMINI_API_KEY` and `CLOUDFLARE_*` are **not** set on Northflank. (If live answers are ever turned on, production requires them again, and also a country source, which does not exist yet.)

Generate `IP_HASH_SECRET` once. It must be at least 32 characters with no spaces; the command below prints 43:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Paste it straight into Northflank, without saving it in a file or showing it to anyone. If it changes, per-IP counters start again; nothing else breaks.

`PUBLIC_BASE_URL` is the public address with `https://` and no trailing slash, as Northflank shows it for the service's public port (for example `https://<service>--<project>.code.run`). Production does not start without it; if the address is not known yet, use a temporary one (§5, step 5). It is read at runtime only; nothing is baked into the image.

### Northflank runtime variables

| Variable | Value | Secret |
|---|---|---|
| `DATABASE_URL` | Neon **pooled** string (host ends in `-pooler`, `sslmode=require`) | yes |
| `IP_HASH_SECRET` | the value generated above | yes |
| `PUBLIC_BASE_URL` | `https://<public address>` | no |
| `APP_PROFILE` | `free` | no |
| `INDEXING_ENABLED` | `false` | no |
| `LIVE_ASK_ENABLED` | `false` | no |
| `REGION_CHECK` | `strict` (no country source: every visitor gets saved answers) | no |
| `TRUSTED_PROXY` | `northflank` (client IP from `X-Envoy-External-Address` only; `X-Forwarded-For` is never read) | no |

Already set by the image, do not override: `DEPLOY_ENV=production`, `NODE_ENV=production`, `HOSTNAME=0.0.0.0`, `PORT=3000`, `NODE_OPTIONS=--max-old-space-size=320`.

Production refuses to start when: `DEPLOY_ENV` is empty or unknown; `INDEXING_ENABLED` is not `false`; `REGION_CHECK` is not `strict`; `LIVE_ASK_ENABLED=true`; `TRUSTED_PROXY` is not `northflank`; a fake profile or provider is set; `IP_HASH_SECRET` is missing or shorter than 32 characters; `PUBLIC_BASE_URL` is missing or not `https://`; `DATABASE_URL` points to a local host or to an unpooled Neon host; `NEON_DATABASE_URL` is set; `QUERY_EXPANSION` is not `off`; `EVIDENCE_GATE_ENABLED=true`. Messages name the variable, never its value.

## 4. The image (GitHub Actions → GHCR)

What the image is (`Dockerfile`):

- `node:26-trixie-slim` pinned by digest, `linux/amd64`, Next.js `output: "standalone"` (only when the Docker build sets `NEXT_OUTPUT=standalone`; local builds are unchanged), `.next/static` and `public` copied next to `server.js`.
- Runs as the `node` user (uid 1000); the app files belong to root and are read-only for it.
- The build context leaves out `.env*`, `docs`, `evals`, `tests`, `scripts` (`.dockerignore`). No build argument carries a secret or `PUBLIC_BASE_URL`.
- SIGTERM: Next.js stops accepting connections, finishes the requests in flight (an answer stream included) and exits with 143.
- At start-up it loads the demo list and the demo snapshots' summary, architecture and saved answers into a bounded in-memory cache, once, in the background. If Neon does not answer the server still starts and the pages load the data on first use. There is no timer: nothing queries Neon unless a visitor asks for something not in the cache.

Build and test locally (no push):

```bash
docker build --platform linux/amd64 -t repomind:local .
pnpm image:test                       # a) production mode + b) DEPLOY_ENV=test (local DB, fake LLM, 512 MB / 0.2 CPU)
pnpm image:test --only production     # what the Image workflow runs
```

`pnpm image:test` copies the demo data into a scratch database `repomind_image` on the local Postgres (dropped at the end; `--keep-db` keeps it) and relays the container's database connection through itself, so it can cut the link and prove that the demo pages are then served from memory.

Publish (needs approval; the commit must be on `main` with a green CI run):

1. GitHub → **Actions** → **Image** → **Run workflow** on `main`.
2. The job summary shows `ghcr.io/someoxygen/repomind:<sha>` and its digest.
3. First time only: GitHub → your profile → **Packages** → `repomind` → **Package settings** → **Change visibility** → **Public**, so Northflank can pull it without credentials. The package is linked to the repository by the image's `org.opencontainers.image.source` label.

## 5. Northflank service (by hand, in the panel)

1. Create a project on the **Sandbox** (free) plan in the Frankfurt (Europe) region.
2. Add a **deployment service** from an **external image**: `ghcr.io/someoxygen/repomind:<sha>` (the SHA tag from §4, never `latest`). No registry credentials (public package).
3. Resources: **0.2 vCPU / 512 MB**, one instance. Do not pick a plan with less memory: the image was tested with 512 MB.
4. Networking: port `3000`, HTTP, **public**.
5. Environment: the variables in §3; mark `DATABASE_URL` and `IP_HASH_SECRET` as secret. `PUBLIC_BASE_URL` must not be empty: the server exits at start-up without an `https://` value. If the public address is not known yet, enter a temporary one, for example `https://repomind.example`.
6. Health checks: HTTP `GET /api/health` on port 3000 (liveness and readiness). It never touches the database, so a check every few seconds costs Neon nothing. Give start-up 30 s: the server answers after about 4 s at 0.2 CPU.
7. Automatic deployment from the registry: **off**.
8. Deploy. If `PUBLIC_BASE_URL` holds the temporary address, replace it with the real public address (`https://`, no trailing slash) and restart the service. Until then the site works, but its canonical and language links point to the temporary address.

Updating: run the Image workflow for the new commit, then change the image tag of the service to the new SHA. Rolling back is the same with the previous SHA; old tags stay in GHCR.

## 6. Checks after a deployment (from your machine)

```bash
pnpm live:check --url https://<public address>
```

Read-only: it checks the Neon database (migrations, the three demo snapshots, missing embeddings, saved answers, size) with `NEON_DATABASE_URL` from `.env`, then the live site (`/api/health`, HSTS, home and demo pages and their APIs, and that the Ask route answers `LIVE_ASK_DISABLED`). It wakes Neon once; do not schedule it.

## 7. Watching the free limits

| Service | Limit | What to watch |
|---|---|---|
| Neon | 1 GB storage, 100 CU-hours a month, 5 GB egress | The compute sleeps after 5 minutes without queries; the web pool closes idle connections after 60 s so it can. Over the egress limit the database is suspended (HTTP 402). The Usage page shows all three. |
| Northflank Sandbox | one small always-on service | Memory in the service metrics: locally the image used about 70 MB idle and 120 MB under 10 parallel clients, out of 512 MB. |
| Gemini / Cloudflare | not used live while `LIVE_ASK_ENABLED=false` | — |
