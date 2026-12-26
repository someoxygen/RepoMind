# RepoMind

> Understand any repo, with answers grounded in real code.

RepoMind indexes a public GitHub repository, draws its architecture from real imports and answers questions with file and line citations. Portfolio project; not affiliated with GitHub or GitHub Next's Repo Mind.

**Status: Stage 1 (skeleton).** The web app, worker, database, i18n (TR/EN), theming and CI are in place. Indexing, search and answers arrive in later stages; see [`docs/plan.md`](docs/plan.md).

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

## Checks

```bash
pnpm lint            # ESLint (incl. module boundaries) + dependency-cruiser (no cycles)
pnpm typecheck
pnpm test            # unit
pnpm test:integration  # needs the database (uses repomind_test)
pnpm build
pnpm test:e2e        # after build; saves screenshots to docs/screenshots/stage-1
```

## Profiles

`APP_PROFILE` selects the providers: `fake` (default for dev and CI), `free` (Gemini free tier + Cloudflare Workers AI, later stages) and `paid` (documented only). The free profile never switches to a paid model.

## License

Not chosen yet.
