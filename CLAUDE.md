# RepoMind

Spec: `PROMPT.md` (Turkish). Plan: `docs/plan.md` (rev. 3, approved; overrides PROMPT.md on models, quota and hosting). Decisions: `docs/decisions/`.

## Current stage
Stage 1 (skeleton) done — awaiting approval. Next: Stage 2 (indexing). Real providers (free profile) are not implemented yet; only fakes.

## Key decisions (plan rev. 3, ADR-0006)
- Three profiles: `APP_PROFILE=fake|free|paid`. Dev/CI default `fake` (no keys, no network). Live default `free`. `paid` (Claude + Voyage, ADR-0002 superseded) is documented only.
- Free profile: Gemini `gemini-4-hydrogen` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`; embeddings Cloudflare `@cf/baai/bge-m3` (1024). Never Groq, never `gemini-3.8-flash`, never auto-switch to a paid model.
- Gemini via Interactions API, always `store: false`, never `previous_interaction_id` (a request-body test is required when the provider is written in Stage 3). The user notice still says data may be used by Google.
- All LLM calls go through `ModelRouter` (`src/infrastructure/llm`). Modules pass a task name, never a model. Fall back only on 429/503/timeout, and only before the first text chunk.
- 429 handling: midnight (Pacific) cooldown only on explicit `quota_exceeded`. 429 without a code → 60 s cooldown + one probe; 3 consecutive failed attempts ≥60 s apart → 1 h, then probe again.
- Quotas: per-model RPM/RPD/TPM (TPM default 200,000) in `quota_counters` + `quota_reservations`, reserved atomically before every call. One Google project, billing disabled.
- Region check (`x-vercel-ip-country`) runs before ModelRouter: EEA/CH/UK/unknown → saved answers only. `LIVE_ASK_ENABLED=false` live until the header is verified.
- Evidence gate (`EVIDENCE_GATE_ENABLED`, default off): skip the model only when there is no text hit and cosine is very low. Never for overview questions (those get repo summary + README).
- Hosting: web on Vercel Hobby, DB on Neon Free (≤700 MB), worker local only, `INDEXING_ENABLED=false` live. Demo data via `pnpm demo:publish`. Demo repos: `honojs/hono`, `scrapy/scrapy`, `axios/axios` (verify in Stage 2; propose alternatives, never raise limits).
- Worker writes are fenced by `index_jobs.lease_version`. Retries resume from `last_completed_stage`; existing embeddings are kept.
- Pin TypeScript 6.0.x (ADR-0004). Use web-tree-sitter WASM (ADR-0003). Exact vector search (ADR-0005).

## Reminders
- Before Stage 3: ask the user for the real AI Studio RPM/TPM/RPD values.

## Rules
- Work stage by stage; stop for approval at the end of each.
- Code, commits and README in English; stage reports in Turkish.
- Modules talk only through `index.ts`; no cycles. External services sit behind `LlmProvider`, `EmbeddingProvider`, `RepositorySource`, each with a fake.
- Never commit secrets. Ask before paid services, deploys, pushes or deleting data (`db:cleanup` and `demo:publish --prune` need explicit flags). Local commits only; never push.

## Commands
- Setup: `pnpm install`, `cp .env.example .env`, `pnpm db:up` (Postgres on 127.0.0.1:54329), `pnpm db:migrate`
- Run: `pnpm dev` (web :3000), `pnpm worker`, `pnpm job:fake` (enqueue a labelled fake job)
- Check: `pnpm lint` (ESLint + boundaries + dependency-cruiser), `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, `pnpm test:e2e` (after build; port 3100; writes docs/screenshots/stage-1)
- Schema change: edit `src/infrastructure/db/schema.ts`, then `pnpm db:generate`; never edit applied migrations.

## Layout notes
- `src/contracts`: pure Zod request/response schemas shared by route handlers and client components (no server imports).
- Tests use database `repomind_test` (created by the test setup); never the dev DB. E2E specs reset tables first.
- Docker: no host bind mounts (they hang on this Docker Desktop setup); named volumes only.
- Next.js 16 docs ship in `node_modules/next/dist/docs` — check them for API changes (e.g. `proxy.ts`, not middleware).
