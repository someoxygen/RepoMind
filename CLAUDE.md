# RepoMind

Spec: `PROMPT.md` (Turkish). Plan: `docs/plan.md` (rev. 3, approved; overrides PROMPT.md on models, quota and hosting). Decisions: `docs/decisions/`.

## Current stage
Stages 1-4 approved (Stage 4 on 2026-12-28; post-approval fixes in `docs/stage-4/README.md` §7). Next: Stage 5 (do not start without approval). Repo: github.com/someoxygen/RepoMind (push to main only with the user's approval, never force). Analysis: `src/modules/indexing/analyze-stage.ts` + `src/modules/architecture` (prompt `analyze.v1`, report `docs/stage-4/README.md`). Demo analyses came from 3.5 FL (Hydrogen gave 503/timeouts on 2026-12-27); fixture from Hydrogen. Analysis chain default is `gemini-3.5-flash-lite` only; Hydrogen is opt-in via `LLM_CHAIN_ANALYZE`. Real providers: GitHub source, Cloudflare embeddings, Gemini (`src/infrastructure/llm/gemini.ts`, Interactions API). Dev DB holds real-embedding snapshots of the fixture and the three demo repos, plus the fake fixture and the injection fixture (`repomind-fixture/injection-repo`, fake embeddings). Answers: `src/modules/answer` (prompt `answer.v3` = v2 + setting defaults: `defaults.ts` adds the chunks that assign options/settings the context reads, never docs/tests; v1/v2 kept for comparison). Measurements: `docs/stage-2/README.md`, `docs/stage-3a/README.md`, `docs/stage-3b/README.md`. The Cloudflare Neuron counter also counts refused requests (panel 7.16K vs counter 7,193 on 2026-12-27); keep it that way.

## Key decisions (plan rev. 3, ADR-0006)
- Three profiles: `APP_PROFILE=fake|free|paid`. Dev/CI default `fake` (no keys, no network). Live default `free`. `paid` (Claude + Voyage, ADR-0002 superseded) is documented only.
- Free profile: live answers `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → saved answers; repo analysis `gemini-3.5-flash-lite` → folder names; `gemini-4-hydrogen` only for repo analysis and only when set in `LLM_CHAIN_ANALYZE` (16 daily requests; ~107–135 s to first text, 503s/timeouts on 2026-12-27, so never in the answer chain); embeddings Cloudflare `@cf/baai/bge-m3` (1024). Ask route `maxDuration` 60 s with `ASK_DEADLINE_MS` 55 s across search, every model attempt and the stream. Never Groq, never `gemini-3.8-flash`, never auto-switch to a paid model.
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
- AI Studio values (2026-12-27): Hydrogen 5 RPM / 250K TPM / 20 RPD, 3.5 FL 15 / 250K / 500, 3.1 FL not shown (app value 400 RPD is provisional).

## Rules
- Work stage by stage; stop for approval at the end of each.
- Code, commits and README in English; stage reports in Turkish.
- Modules talk only through `index.ts`; no cycles. External services sit behind `LlmProvider`, `EmbeddingProvider`, `RepositorySource`, each with a fake.
- Never commit secrets. Ask before paid services, deploys, pushes or deleting data (`db:cleanup` and `demo:publish --prune` need explicit flags). Local commits only; never push.

## Commands
- Setup: `pnpm install`, `cp .env.example .env`, `pnpm db:up` (Postgres on 127.0.0.1:54329), `pnpm db:migrate`
- Run: `pnpm dev` (web :3000), `pnpm worker`, `pnpm job:fake` (enqueue a labelled fake job)
- Analysis (Stage 4): `pnpm analysis:rerun <id>` then `LLM_PROVIDER=gemini pnpm worker --until-idle` (no embeddings; at most 2 LLM calls; a failed run keeps the previous analysis), `pnpm analysis:facts <id>` (deterministic facts only, no LLM), `pnpm analysis:preview <id> [--prompt]` (dry run), `pnpm analysis:report` (TR/EN review file), `pnpm verify:architecture` (edges → import lines, 20 imports vs GitHub raw), `pnpm screenshots:demo [baseUrl]` (real demo diagrams, needs a running server).
- Indexing: `pnpm index:repo <github url>` (then `pnpm worker`), `pnpm index:fixture` (in-process), `pnpm inspect:repo <url>` (dry run, no DB, Neuron estimate), `pnpm analysis:rerun <snapshotId>`, `pnpm job:retry <snapshotId> [--from <stage>]` (requeue a failed job, keeps vectors). Real embeddings without editing .env: prefix `EMBEDDING_PROVIDER=cloudflare REPOSITORY_SOURCE=github`.
- Search: `pnpm search <snapshotId> "question" [--mode vector|text|hybrid|hybrid_priority]`, `pnpm search:classify [snapshotId] [--force]` (file kinds in place, no re-embedding). Eval: `EMBEDDING_PROVIDER=cloudflare pnpm eval:search --split dev|test|all [--tuning t.json] [--latency n]` (query vectors cached in `query_embeddings`). Tune on `dev` only; the `test` split of `evals/search/questions.json` was run once and must not drive tuning.
- Answers: Ask tab on `/[locale]/snapshots/<id>` (needs `LIVE_ASK_ENABLED=true`; fake LLM directives `[fake:slow|interrupt|noevidence|hostile]` in the question for dev/e2e). `pnpm llm:probe [--models a,b]` (one tiny real request per model), `LLM_PROVIDER=gemini EMBEDDING_PROVIDER=cloudflare pnpm eval:answers [--pin model] [--only ids]` (writes `docs/stage-3b/answers-<model>.md`), `pnpm eval:answers --injection [--fake]`. Also `--questions evals/answers/questions-holdout.json` (held-out, run once per prompt/model), `--prompt answer.v1|answer.v2`, `--context current|legacy`, and `--report runA:label,... [--also ...] --out name --intro file [--dir docs/stage-4]` (one Markdown file with the cited code, no network); `--pace ms` (free tier is 15 RPM) and `--merge` (rerun only some ids into an existing run). Default-value set: `evals/answers/questions-defaults.json` (held-out, run once per prompt). Search eval also takes `--questions evals/search/questions-3b.json --split test3b` (held-out, run once), `--context tiered|rank`, `--budget n`, `--expand off|tr|all` (expansions cached in `evals/search/expansions.json`).
- Checks with network/keys: `pnpm embeddings:probe` (real bge-m3 calls, ~40 neurons), `pnpm batching:probe <axiosSnapshotId> [--dry-run]` (live packing check, <=200 neurons), `pnpm eval:vector <snapshotId> <questions.json>` (vector-only retrieval, ~1 neuron), `pnpm verify:chunks [n]`, `pnpm interrupt:demo [owner/name]` (test DB), `pnpm fixture:digest`
- Cleanup: `pnpm db:cleanup [--days 30]` is a dry run; deleting needs `--confirm` (ask the user first)
- Check: `pnpm lint` (ESLint + boundaries + dependency-cruiser), `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, `pnpm build:trace` (after build: traced server files and size; fails on .env, tests, evals, docs, screenshots, scripts), `pnpm test:e2e` (after build; port 3100; screenshots to test-results/screenshots). Approved screenshots only via `pnpm test:e2e:screenshots stage-1|stage-2|stage-3b|stage-4|all`.
- Schema change: edit `src/infrastructure/db/schema.ts`, then `pnpm db:generate`; never edit applied migrations.

## Layout notes
- `src/contracts`: pure Zod request/response schemas shared by route handlers and client components (no server imports).
- Tests use database `repomind_test` (created by the test setup); never the dev DB. E2E specs reset tables first.
- Docker: no host bind mounts (they hang on this Docker Desktop setup); named volumes only. To run something in a Linux container use `docker create` + `docker cp` (set `MSYS_NO_PATHCONV=1` in Git Bash).
- Providers are chosen independently: `LLM_PROVIDER`, `EMBEDDING_PROVIDER`, `REPOSITORY_SOURCE` (defaults from `APP_PROFILE`).
- Pure code shared with client components lives in `src/contracts` (e.g. `github-url.ts`); module barrels pull in server code.
- web-tree-sitter and grammar .wasm files are read from package dirs at runtime and listed in `serverExternalPackages`; never `require.resolve("*.wasm")` (Turbopack turns it into a WASM import). Keep the `/* turbopackIgnore: true */` comments on those runtime paths: without them Turbopack traces the whole project into every server function (check with `pnpm build:trace`).
- Code questions: the model context holds at most 2 docs files (1 chunk each) and the answer prompt tells the model the source code wins over docs; docs/overview questions are not limited.
- Chunk content = lines start..end joined by "\n", no trailing newline. Paths are byte-exact (no Unicode normalization or case folding).
- Screenshots: `tests/e2e/screenshot-path.ts`. A plain E2E run never writes to `docs/screenshots`; rewrite a stage's approved record only when the change is intended, with `pnpm test:e2e:screenshots <stage>`.
- LLM: `ModelRouter` gets quotas through `QuotaPort` (`modules/usage/llm-quota.ts`); build it with `buildRouter` (`modules/answer`). Gemini counts thinking tokens against `max_output_tokens`. Citation markers `[[cN]]` are parsed by `CitationParser`; repository text and browser history go into tagged data blocks only. Model output is rendered with `skipHtml` + `rehype-sanitize`, http/https links only.
- File kinds/translation groups are path-only (`src/modules/indexing/classify.ts`); bump `FILE_CLASS_VERSION` when rules change and run `pnpm search:classify`. Never re-embed for them.
- Every search SQL filters by `snapshot_id` (tested with two snapshots of identical content).
- Cloudflare bge-m3 pads every input to the longest in a request; `texts x longest` must stay <= 60,000 tokens. Batches are packed by `packBatch` (src/modules/indexing/batching.ts); never go back to fixed-size batches.
- Next.js 16 docs ship in `node_modules/next/dist/docs` — check them for API changes (e.g. `proxy.ts`, not middleware).
