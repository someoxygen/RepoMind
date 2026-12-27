# RepoMind

Spec: `PROMPT.md` (Turkish). Plan: `docs/plan.md` (rev. 3, approved; overrides PROMPT.md on models, quota and hosting). Decisions: `docs/decisions/`.

## Current stage
Stage 3 is split: 3A search (no LLM), 3B Gemini answers + UI. Stage 3A done (2026-12-27) — awaiting approval. Next: 3B (do not start without approval). Real providers: GitHub source and Cloudflare embeddings exist; Gemini does not yet (`LLM_PROVIDER=gemini` throws). Dev DB holds real-embedding snapshots of the fixture and the three demo repos (plus the fake fixture snapshot), classified (`files.kind`, `fc1`). Search: `src/modules/search` (hybrid + kind priority, tuned on the dev split; test split Recall@5 87.5 %). Measurements: `docs/stage-2/README.md`, `docs/stage-3a/README.md`. Open: the Cloudflare dashboard Neuron value for 2026-12-27 is still to be compared.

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
- Before Stage 3B: ask the user for the real AI Studio RPM/TPM/RPD values.

## Rules
- Work stage by stage; stop for approval at the end of each.
- Code, commits and README in English; stage reports in Turkish.
- Modules talk only through `index.ts`; no cycles. External services sit behind `LlmProvider`, `EmbeddingProvider`, `RepositorySource`, each with a fake.
- Never commit secrets. Ask before paid services, deploys, pushes or deleting data (`db:cleanup` and `demo:publish --prune` need explicit flags). Local commits only; never push.

## Commands
- Setup: `pnpm install`, `cp .env.example .env`, `pnpm db:up` (Postgres on 127.0.0.1:54329), `pnpm db:migrate`
- Run: `pnpm dev` (web :3000), `pnpm worker`, `pnpm job:fake` (enqueue a labelled fake job)
- Indexing: `pnpm index:repo <github url>` (then `pnpm worker`), `pnpm index:fixture` (in-process), `pnpm inspect:repo <url>` (dry run, no DB, Neuron estimate), `pnpm analysis:rerun <snapshotId>`, `pnpm job:retry <snapshotId> [--from <stage>]` (requeue a failed job, keeps vectors). Real embeddings without editing .env: prefix `EMBEDDING_PROVIDER=cloudflare REPOSITORY_SOURCE=github`.
- Search: `pnpm search <snapshotId> "question" [--mode vector|text|hybrid|hybrid_priority]`, `pnpm search:classify [snapshotId] [--force]` (file kinds in place, no re-embedding). Eval: `EMBEDDING_PROVIDER=cloudflare pnpm eval:search --split dev|test|all [--tuning t.json] [--latency n]` (query vectors cached in `query_embeddings`). Tune on `dev` only; the `test` split of `evals/search/questions.json` was run once and must not drive tuning.
- Checks with network/keys: `pnpm embeddings:probe` (real bge-m3 calls, ~40 neurons), `pnpm batching:probe <axiosSnapshotId> [--dry-run]` (live packing check, <=200 neurons), `pnpm eval:vector <snapshotId> <questions.json>` (vector-only retrieval, ~1 neuron), `pnpm verify:chunks [n]`, `pnpm interrupt:demo [owner/name]` (test DB), `pnpm fixture:digest`
- Cleanup: `pnpm db:cleanup [--days 30]` is a dry run; deleting needs `--confirm` (ask the user first)
- Check: `pnpm lint` (ESLint + boundaries + dependency-cruiser), `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, `pnpm test:e2e` (after build; port 3100; writes docs/screenshots/stage-1)
- Schema change: edit `src/infrastructure/db/schema.ts`, then `pnpm db:generate`; never edit applied migrations.

## Layout notes
- `src/contracts`: pure Zod request/response schemas shared by route handlers and client components (no server imports).
- Tests use database `repomind_test` (created by the test setup); never the dev DB. E2E specs reset tables first.
- Docker: no host bind mounts (they hang on this Docker Desktop setup); named volumes only. To run something in a Linux container use `docker create` + `docker cp` (set `MSYS_NO_PATHCONV=1` in Git Bash).
- Providers are chosen independently: `LLM_PROVIDER`, `EMBEDDING_PROVIDER`, `REPOSITORY_SOURCE` (defaults from `APP_PROFILE`).
- Pure code shared with client components lives in `src/contracts` (e.g. `github-url.ts`); module barrels pull in server code.
- web-tree-sitter and grammar .wasm files are read from package dirs at runtime and listed in `serverExternalPackages`; never `require.resolve("*.wasm")` (Turbopack turns it into a WASM import).
- Chunk content = lines start..end joined by "\n", no trailing newline. Paths are byte-exact (no Unicode normalization or case folding).
- Stage 1 screenshots are only rewritten with `UPDATE_STAGE1_SCREENSHOTS=1`; the E2E run writes Stage 2 screenshots to `docs/screenshots/stage-2`.
- File kinds/translation groups are path-only (`src/modules/indexing/classify.ts`); bump `FILE_CLASS_VERSION` when rules change and run `pnpm search:classify`. Never re-embed for them.
- Every search SQL filters by `snapshot_id` (tested with two snapshots of identical content).
- Cloudflare bge-m3 pads every input to the longest in a request; `texts x longest` must stay <= 60,000 tokens. Batches are packed by `packBatch` (src/modules/indexing/batching.ts); never go back to fixed-size batches.
- Next.js 16 docs ship in `node_modules/next/dist/docs` — check them for API changes (e.g. `proxy.ts`, not middleware).
