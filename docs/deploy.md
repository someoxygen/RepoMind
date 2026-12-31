# Deploying RepoMind (Vercel Hobby + Neon Free, Frankfurt)

The live site serves the published demo repositories only. Indexing runs on your
machine (`pnpm worker`); the live database gets data from `pnpm demo:publish`,
one way, from your local database. Plan: [`docs/plan.md`](plan.md) §10.

| Part | Where | Region |
|---|---|---|
| Web (Next.js server functions) | Vercel Hobby | `fra1` (Frankfurt), pinned in [`vercel.json`](../vercel.json) |
| Database (PostgreSQL + pgvector) | Neon Free (≤ 700 MB used, 1 GB limit) | AWS Europe Central 1 (Frankfurt, `aws-eu-central-1`) |
| Worker and indexing | Your machine only | — |

Nothing in this guide deploys by itself:

- `vercel.json` sets `"git": { "deploymentEnabled": false }`: pushes to GitHub never start a deployment, even after the repository is connected to Vercel.
- The first deployment of a new project is always production on Vercel; §5 makes it a staged one (`--prod --skip-domain`), promoted to the domain only after approval.
- Every Vercel build runs `pnpm vercel-build` = `pnpm deploy:check && next build`. `deploy:check` refuses a production or preview build whose settings break the rules below, before anything is built.
- At start-up the server checks the same rules again (`src/infrastructure/config/env.ts`) and does not start if one is broken.

## 1. Neon

1. Create a project at <https://console.neon.tech>:
   - Region: **AWS Europe Central 1 (Frankfurt)**.
   - Postgres version: 17 (the local database runs `pgvector/pgvector:pg17`).
2. Copy two connection strings from **Connect**, both with `sslmode=require`:
   - **Direct** (host without `-pooler`): used only on your machine, for migrations and `demo:publish`.
   - **Pooled** (host ends in `-pooler`): used only by Vercel as `DATABASE_URL`. The app connects with `prepare: false`, which PgBouncer transaction mode needs.
3. Put the direct one in your local `.env`, never in git and never on Vercel:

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

Generate `IP_HASH_SECRET` once. It must be at least 32 characters with no spaces; the command below prints 43:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Paste it straight into Vercel, without saving it in a file or showing it to anyone. If it changes, per-IP counters start again; nothing else breaks.

`PUBLIC_BASE_URL` is the production address with `https://` and no trailing slash, for example `https://<project>.vercel.app`. Vercel shows the address when the project is created. It is required in production only.

### Vercel environment variables

Set these for **Production** and for **Preview**:

| Variable | Production | Preview | Notes |
|---|---|---|---|
| `DATABASE_URL` | Neon **pooled** string | same, or a Neon branch | `deploy:check` rejects a non-pooled Neon host and local hosts |
| `APP_PROFILE` | `free` | `free` | `fake` is rejected |
| `INDEXING_ENABLED` | `false` | `false` | required |
| `LIVE_ASK_ENABLED` | `false` | `false` | required in Preview; in Production it stays `false` until the header check (§5) and your approval |
| `REGION_CHECK` | `vercel` | `vercel` | `off` is rejected |
| `TRUSTED_PROXY` | `vercel` | `vercel` | required |
| `IP_HASH_SECRET` | generated, ≥ 32 chars | generated (may be the same) | required |
| `PUBLIC_BASE_URL` | `https://<project>.vercel.app` | not needed | https only |
| `EVIDENCE_GATE_ENABLED` | `false` | `false` | `deploy:check` requires `false` |
| `QUERY_EXPANSION` | `off` | `off` | `deploy:check` requires `off` |
| `GEMINI_API_KEY` | your key | your key | needed by the free profile; no live LLM call while `LIVE_ASK_ENABLED=false` |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | yours | yours | embeds the question in live answers; Workers AI permission only |

Do **not** set `NEON_DATABASE_URL`, `GITHUB_TOKEN` or any `LLM_PROVIDER` / `EMBEDDING_PROVIDER` override on Vercel. Every other variable keeps its default from `src/infrastructure/config/env.ts` (quotas, chains, timeouts).

## 4. Vercel project (no deployment yet)

Use the CLI so that creating the project does not import the repository:

```bash
pnpm dlx vercel@latest login
pnpm dlx vercel@latest link          # in the repo root: create a new project, e.g. "repomind"
```

- The Vercel docs do not say whether `vercel link` or `vercel project create` starts a deployment. With no Git connection and no `vercel deploy`, nothing gets built.
- Do not use **Add New → Project → Import Git Repository** in the dashboard for the first deployment. Importing builds the project right away; that is the dashboard's usual flow, not checked against the Vercel docs.
- Project settings to check:
  - Framework: Next.js.
  - Build command: from `vercel.json`.
  - **Node.js version: 26.x.** Vercel supports 26.x (the default for new projects), 24.x and 22.x for builds and functions (<https://vercel.com/docs/functions/runtimes/node-js/node-js-versions>). `engines.node` in `package.json` overrides the project setting. The docs map `>=22.0.0` to the latest 26.x but do not list `>=26.0.0` itself. Check that the build log shows Node 26.
- Add the variables of §3, either in the dashboard (Settings → Environment Variables, with the Production and Preview boxes ticked) or with `pnpm dlx vercel@latest env add <NAME> production` / `preview`.

## 5. First deployment: staged production, promoted only after approval

**The first deployment of a new Vercel project is always a production deployment.** This holds even for `vercel deploy` without `--prod`, and even for `vercel deploy --target=preview`. Vercel counts any deployment in the project, failed or canceled ones included; deleted ones do not count. Source: <https://vercel.com/docs/deployments/environments>. The docs give no command that makes the first deployment a preview.

So the first deployment is a *staged* production deployment: it is built with the Production variables but not put on the production domain. The domain is assigned only after approval.

**Never run plain `vercel deploy` as the first deployment**: it becomes production and is assigned the production domain right away.

1. **Staged production deployment**:

   ```bash
   pnpm dlx vercel@latest deploy --prod --skip-domain
   ```

   - `--skip-domain` (only with `--prod`) turns off the automatic aliasing of the production domains to the new deployment. Source: <https://vercel.com/docs/cli/deploy>.
   - The build log must show `deploy:check: production settings ok`.
   - The deployment gets its own generated URL.
   - The docs do not say explicitly that `--skip-domain` also applies to a project's very first deployment. Before going on, open the project's Domains page (or `https://<project>.vercel.app`) and confirm that the production domain serves nothing. If it serves this deployment, stop and report.
2. **Checks on the generated deployment URL**:
   - home page and the three demo snapshots (summary, architecture, files);
   - saved answers in the Ask tab, with their labels;
   - a non-demo GitHub URL shows "New repositories are not indexed on the live site";
   - security headers and CSP (no console errors);
   - cold start time (Neon scales to zero after 5 minutes);
   - Functions tab: region `fra1`;
   - build log: Node.js 26.
3. **Approval**. The production domain is assigned only after the owner approves the deployment and its check results. This is not done automatically or by default.
4. **Promote**. Promoting assigns the production domains without rebuilding (<https://vercel.com/docs/cli/promote>). Then repeat the checks on `PUBLIC_BASE_URL`.

   ```bash
   pnpm dlx vercel@latest promote <deployment-url>
   ```

5. **Live answers stay off** (`LIVE_ASK_ENABLED=false`) until the `x-vercel-ip-country` check (plan R16):
   - send a forged header to production and confirm that Vercel overwrites it;
   - keep the result with the stage report;
   - turn it on only with a separate approval.

**Later deployments**: once the project has a deployment, `vercel deploy` without `--prod` creates a preview, built with the Preview variables. The order is:

1. `pnpm dlx vercel@latest deploy` (preview);
2. the checks on the preview URL;
3. approval;
4. production: either `pnpm dlx vercel@latest deploy --prod --skip-domain` and then `promote`, or `pnpm dlx vercel@latest deploy --prod`.

Promoting a preview deployment instead asks for confirmation and makes a new production deployment.

## 6. Watching the free limits

| Service | Limit | What to watch |
|---|---|---|
| Neon | 1 GB storage, 100 CU-hours a month, 5 GB egress | Over the egress limit the database is suspended (HTTP 402). The Usage page shows all three. |
| Vercel Hobby | 300 s function limit, 2 GB memory | The Ask route is set to 60 s. |
| Gemini / Cloudflare | per-model RPD, 9,000 Neurons a day (app limit) | `usage_events` and `quota_counters` in the live database. |
