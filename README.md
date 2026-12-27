# RepoMind

> Understand any repo, with answers grounded in real code.

RepoMind indexes a public GitHub repository, draws its architecture from real imports and answers questions with file and line citations. Portfolio project; not affiliated with GitHub or GitHub Next's Repo Mind.

**Status: Stage 3A (search) done.** Repositories are downloaded as archives (never executed), filtered, chunked with tree-sitter, linked by their imports, embedded with Cloudflare Workers AI (`@cf/baai/bge-m3`, 1024 dimensions) and grouped into folder modules. Search combines exact vector search, full-text search (OR, `ts_rank_cd`), symbol and file-name matches with RRF, prefers source files for code questions, shows one page per translated document and selects context (≤ 3 chunks per file, import neighbours, token budget); no LLM is involved yet. Measurements: [`docs/stage-2/README.md`](docs/stage-2/README.md), [`docs/stage-3a/README.md`](docs/stage-3a/README.md). Answers with Gemini and the Ask tab arrive in Stage 3B; see [`docs/plan.md`](docs/plan.md).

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
pnpm test:e2e        # after build; saves screenshots to docs/screenshots/stage-2
```

## Profiles

`APP_PROFILE` selects the providers: `fake` (default for dev and CI), `free` (Gemini free tier + Cloudflare Workers AI) and `paid` (documented only). The free profile never switches to a paid model. `LLM_PROVIDER`, `EMBEDDING_PROVIDER` and `REPOSITORY_SOURCE` override single providers, e.g. real embeddings with a fake LLM.

## License

[MIT](LICENSE) © 2026 Mustafa Yücel
