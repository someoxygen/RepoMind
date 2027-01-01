# RepoMind

[![CI](https://github.com/someoxygen/RepoMind/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/someoxygen/RepoMind/actions/workflows/ci.yml)

> Understand any repo, with answers grounded in real code.

Repository: <https://github.com/someoxygen/RepoMind>

RepoMind indexes a public GitHub repository, draws its architecture from real imports and answers questions with file and line citations. Portfolio project; not affiliated with GitHub or GitHub Next's Repo Mind.

**Status: Stages 1-5 approved (Stage 5: quality, security, accessibility; approved on 2026-12-28 with follow-up fixes). Stage 6 (deploy) in progress: demo data is on Neon; the Northflank Docker image and its checks are done locally; nothing is deployed yet.** Repositories are downloaded as archives (never executed), filtered, chunked with tree-sitter, linked by their imports, embedded with Cloudflare Workers AI (`@cf/baai/bge-m3`, 1024 dimensions) and grouped into folder modules. Search combines exact vector search, full-text search, symbol and file-name matches with RRF and picks context with a tiered token budget. The Ask tab streams answers from the Gemini free tier (gemini-3.5-flash-lite, then gemini-3.1-flash-lite, then saved answers) through a model router (per-model quotas, cooldowns, a 55 s request deadline, region check) with citations that open the cited lines in a code panel, pinned to the commit. Answers to code questions rest on the source code and explain the flow step by step; when the behaviour depends on an option or setting, the code that sets its default is added to the context and the answer never guesses a default it cannot see (prompt `answer.v3`). Pages send a nonce-based Content Security Policy and the usual security headers; the main screens pass an automated WCAG 2.2 AA scan (axe) in both languages and themes and can be used with the keyboard alone. Measurements: [`docs/stage-2/README.md`](docs/stage-2/README.md), [`docs/stage-3a/README.md`](docs/stage-3a/README.md), [`docs/stage-3b/README.md`](docs/stage-3b/README.md), [`docs/stage-5/README.md`](docs/stage-5/README.md) (answer evaluation, security, accessibility, page speed); plan: [`docs/plan.md`](docs/plan.md).

## Requirements

- Node.js 26+, pnpm 10.34+
- Docker Desktop (local PostgreSQL + pgvector)

## Run locally

```bash
pnpm install
cp .env.example .env          # APP_PROFILE=fake: no API keys, no network
pnpm db:up                    # Postgres + pgvector on 127.0.0.1:54329
pnpm db:migrate
pnpm dev                      # web on http://localhost:3000
pnpm worker                   # in a second terminal
pnpm job:fake                 # enqueue a fake job; open the printed URL
```

### Index a real repository

```bash
pnpm index:fixture                                    # built-in fixture repo, no network
REPOSITORY_SOURCE=github pnpm index:repo https://github.com/axios/axios
pnpm worker                                           # runs the queued job
pnpm inspect:repo https://github.com/axios/axios      # dry run: limits, skip reasons, modules, Neuron estimate
pnpm job:retry <snapshotId> [--from downloading]      # requeue a failed job; keeps its embeddings
```

Resubmitting a repository whose snapshot failed requeues it (it resumes where it stopped and keeps its embeddings), unless the failure was about the repository itself (too large, too many files, not found).

### Summary and architecture

The analyzing step reads the technologies, entry points, languages and license from the manifests (`package.json`, `pyproject.toml`, `setup.cfg`, `requirements*.txt`, LICENSE), groups code files into 5-15 folder modules and builds the module graph from the resolved imports (type-only imports are marked). With `LLM_PROVIDER=gemini` the analyze chain (`gemini-3.5-flash-lite` by default; `gemini-4-hydrogen` only when set in `LLM_CHAIN_ANALYZE`) names and describes the modules in Turkish and English and writes the summary and a reading order; every file path in its output is checked against the snapshot. The Summary tab shows the result with links to the source lines; the Architecture tab shows the diagram (React Flow + dagre) or an accessible list view (default on mobile).

```bash
pnpm analysis:rerun <snapshotId>                    # queue only the analyzing step (no embeddings)
LLM_PROVIDER=gemini pnpm worker --until-idle        # run it; at most 2 LLM calls, a failed run keeps the previous analysis
pnpm analysis:facts <snapshotId>                    # recompute only the deterministic facts (no LLM)
pnpm verify:architecture                            # every module edge traced to import lines; 20 imports compared with GitHub
pnpm analysis:tr-terms [--apply]                    # apply the Turkish term list to stored analyses (dry run by default)
pnpm screenshots:diagram [baseUrl]                  # demo diagrams at 1280/1440 px: smallest text (>= 11 px), overflow, screenshots
```

The diagram never shrinks text below its readable size (11 px): on wide screens it uses the full window width, a graph that does not fit opens at its left edge and is panned (drag or scroll; Ctrl + wheel zooms), and a full-screen button opens it over the page. Turkish texts keep the established terms ("promise", "interceptor", "dokümantasyon"; `src/modules/architecture/tr-terms.ts`): the list is part of the prompt (`analyze.v2`) and applied to every Turkish text the model returns.

### Ask questions

Open a ready snapshot (`/en/snapshots/<id>`) and use the Ask tab. With the fake profile the answer is a labelled placeholder that cites real chunks, so the whole flow works offline. For real answers set `LLM_PROVIDER=gemini` with `GEMINI_API_KEY` and `LIVE_ASK_ENABLED=true` in `.env` (live it stays `false`: there is no country source yet). Questions go to Google's free Gemini API, which may use them to improve its products; the app shows this notice on every page. Locally `REGION_CHECK=off`; in production the EEA, Switzerland, the UK and unknown countries only get saved answers.

```bash
pnpm llm:probe                                           # one small real request per model: id, streaming, store=false, tokens
LLM_PROVIDER=gemini EMBEDDING_PROVIDER=cloudflare pnpm eval:answers   # 10-question answer set, pinned to gemini-3.5-flash-lite
LLM_PROVIDER=gemini EMBEDDING_PROVIDER=cloudflare pnpm eval:answers --questions evals/answers/questions-holdout.json --prompt answer.v1 --context legacy   # compare prompts
LLM_PROVIDER=gemini pnpm eval:answers --injection        # prompt-injection fixture with the real model (--fake for offline)
pnpm eval:answers --report runA:label,runB --out review   # one Markdown file with every answer and the cited code
```

### Example: checking an answer against the code

Answers cite chunks; the claim still has to hold in the code. Stage 3B's review asked how axios orders interceptors. At commit [`336118113ba9`](https://github.com/axios/axios/tree/336118113ba94460b58e93842315e8701163ab9f) the code says:

1. `interceptors.request.use()` and `interceptors.response.use()` append a handler to an `InterceptorManager` ([`lib/core/Axios.js#L61-L64`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L61-L64), [`lib/core/InterceptorManager.js#L99`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/InterceptorManager.js#L99)); `forEach` walks the handlers in registration order ([`#L164-L172`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/InterceptorManager.js#L164-L172)).
2. For each request interceptor, `_request` reads `config.transitional || transitionalDefaults` and, when `legacyInterceptorReqResOrdering` is set, **unshifts** it onto the chain, otherwise pushes it ([`lib/core/Axios.js#L230-L246`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L230-L246)).
3. The default is `legacyInterceptorReqResOrdering: true` ([`lib/defaults/transitional.js#L7`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/defaults/transitional.js#L7), used as `defaults.transitional` in [`lib/defaults/index.js#L40`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/defaults/index.js#L40)). So **by default the request interceptor registered last runs first**.
4. Response interceptors are always pushed, so they run in registration order ([`lib/core/Axios.js#L249-L251`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L249-L251)); the chain runs front to back ([`#L257-L267`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L257-L267) for async interceptors, [`#L272-L278`](https://github.com/axios/axios/blob/336118113ba94460b58e93842315e8701163ab9f/lib/core/Axios.js#L272-L278) for synchronous ones).
5. With `transitional: { legacyInterceptorReqResOrdering: false }` request interceptors also run in registration order.

The deciding default lives in a file the question does not mention, and it was not in the model's context: one Stage 3B answer got this right from the docs, another (told to prefer code over docs) got it wrong. This is why every citation opens the exact lines, and why answers are reviewed against the code.

Running axios 1.23.0 (its `lib/core/Axios.js`, `InterceptorManager.js` and `defaults/transitional.js` are byte-identical to the indexed commit) with two request and two response interceptors and a stub adapter confirms it: `request B (2nd) -> request A (1st) -> adapter -> response A -> response B` by default, and registration order for both with `legacyInterceptorReqResOrdering: false`. The fix is general, not an axios rule: `answer.v3` adds the chunks that assign the options and settings the code in the context reads (`name: value`, `NAME = value`, parameter defaults; never docs or tests) and tells the model not to guess a default it cannot see. It stays the live prompt, but it is not a measured win: on the six held-out default-value questions it did not beat `answer.v2` (3 right vs 4), and that set was run only before the last fix to `answer.v3` (docs examples no longer count as a definition) and has not been measured since. The gains are on the interceptor case and on citation validity in the 16 existing questions.

### Search a snapshot (no LLM)

```bash
pnpm search <snapshotId> "How does the CORS middleware answer preflight requests?"   # ranked files + selected context
pnpm search:classify                                   # classify files of older snapshots in place (no re-embedding)
EMBEDDING_PROVIDER=cloudflare pnpm eval:search --split dev   # Recall@5 / MRR on evals/search/questions.json
```

Query embeddings are cached in the database (keyed by a hash; the question text is not stored), so repeated searches and evaluations cost no Neurons.

With real embeddings (`EMBEDDING_PROVIDER=cloudflare`), `pnpm embeddings:probe` checks the key, the vector size and the limits (about 40 Neurons), and `pnpm eval:vector <snapshotId> docs/stage-2/vector-eval-axios.questions.json` runs a vector-only retrieval check (no LLM).

Embeddings are fake unless `EMBEDDING_PROVIDER=cloudflare` with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (Workers AI permission only) in `.env`. Put each value right after `=` and keep comments on their own line; an empty or comment-only required value stops startup with a message naming the key. Inputs are never truncated: a chunk too long for the model is split at line boundaries, and a single line that cannot fit is skipped, counted and listed on the snapshot page. The daily Neuron budget (`QUOTA_CF_NEURONS_PER_DAY`, default 9,000) is reserved before every request. `GITHUB_TOKEN` (no scopes) raises GitHub's limit from 60 to 5,000 requests/hour. `pnpm db:cleanup` lists snapshots unused for 30 days; it deletes only with `--confirm` and never touches demo repositories.

## Checks

```bash
pnpm lint            # ESLint (incl. module boundaries) + dependency-cruiser (no cycles)
pnpm typecheck
pnpm test            # unit
pnpm test:integration  # needs the database (uses repomind_test)
pnpm build
pnpm build:trace     # after build: files traced into the server (what the standalone image carries); fails on .env, tests, docs, screenshots
pnpm test:e2e        # after build; screenshots go to test-results/screenshots
pnpm test:e2e:screenshots stage-3b   # rewrite the approved screenshots of one stage (stage-1|stage-2|stage-3b|stage-4|all)
pnpm audit --prod    # dependency advisories of what is deployed
```

Answer quality (needs keys; uses the free Gemini quota and stops at its daily limit, then resumes):

```bash
LLM_PROVIDER=gemini EMBEDDING_PROVIDER=cloudflare pnpm eval --split dev --label try1   # new run in evals/runs/
LLM_PROVIDER=gemini pnpm eval --judge <runId> --judge-model gemini-3.5-flash-lite        # blind judge
pnpm eval --report <runIdA>,<runIdB> --judge-model gemini-3.5-flash-lite                  # Markdown table
```

Stage 5 results (30 questions written from the code and committed before any run: 15 development, 15 test; axios, hono and scrapy; Turkish and English; 6 unanswerable, 6 that depend on a default setting). Answers from `gemini-3.5-flash-lite` (`answer.v3`), blind judge `gemini-3.5-flash-lite` (final; `gemini-4-hydrogen` gave 8 of 15 verdicts on 2026-12-31 before 503/500 errors, so it was not used: the two judges are not mixed. On those 8 it agreed with 3.5 Flash-Lite on all overall verdicts and 12 of 13 citation verdicts; see the report §2.4). The judge is the same model as the answering model, which may make it lenient; a 30% human-review sample agreed on 8 of 9 verdicts. The test split was run once and not used for tuning; the development split is where the failures were studied:

| Split | Recall@5 | Valid citations | Citations supporting the claim | Unanswerable → refused | Answerable → refused | Correct / partial / wrong |
|---|---|---|---|---|---|---|
| Development (15) | 66.7% | 22/22 | 20/22 (90.9%) | 3/3 | 2/12 | 7 / 2 / 1 |
| Test (15, run once) | 87.5% | 28/28 | 27/28 (96.4%) | 3/3 | 0/12 | 12 / 0 / 0 |

With 15 questions per split the gap between the two is not a firm quality difference: three development questions hit places where search misses the file that sets a default. Human review of a 30% sample (9 items) agreed with the judge on 8 of 9 overall verdicts and on every citation verdict (the reviewer used AI assistance; 5 of the 9 were unanswerable questions). Query expansion was tried once on the development split and stayed off (Recall@5 66.7% → 62.5%). Details: [`docs/stage-5/README.md`](docs/stage-5/README.md), per-question tables: [`docs/stage-5/eval-runs.md`](docs/stage-5/eval-runs.md).

Saved answers (shown when live answers are unavailable) are either saved model answers or answers prepared by hand from the cited code and reviewed; the Ask tab labels which one it is. `pnpm saved:draft --report` checks every citation against the snapshot's chunks and that the code names in each cited sentence appear in the cited code.

## Deploy

The live site is one always-on Docker container on Northflank Sandbox (Frankfurt) with Neon Free in Frankfurt; it serves the published demo repositories, and indexing stays local. The image is built by the manual **Image** workflow (only on `main`, only after a green CI run, tagged with the commit SHA) and pushed to GHCR. Step by step, including the Northflank panel and the runtime variables: [`docs/deploy.md`](docs/deploy.md).

```bash
pnpm db:migrate:neon          # migrations on NEON_DATABASE_URL (local .env only)
pnpm demo:publish             # dry run: demo snapshots + approved saved answers, row counts, size estimate (stops over 700 MB)
pnpm demo:publish --confirm   # write in one transaction; a second run changes nothing
docker build --platform linux/amd64 -t repomind:local .
pnpm image:test               # production-mode refusals + DEPLOY_ENV=test run at 512 MB / 0.2 CPU, cache proof
pnpm live:check --url https://<public address>   # read-only checks of Neon and the live site, by hand
```

Nothing deploys on a push: the Northflank service runs a fixed image tag and its automatic deployment is off. Live, the server needs no provider key (`LIVE_ASK_ENABLED=false`), every visitor gets saved answers (`REGION_CHECK=strict`), and `/api/health` never touches the database so Neon can sleep.

## Profiles

`APP_PROFILE` selects the providers: `fake` (default for dev and CI), `free` (Gemini free tier + Cloudflare Workers AI) and `paid` (documented only). The free profile never switches to a paid model. `LLM_PROVIDER`, `EMBEDDING_PROVIDER` and `REPOSITORY_SOURCE` override single providers, e.g. real embeddings with a fake LLM.

## License

[MIT](LICENSE) © 2026 Mustafa Yücel
