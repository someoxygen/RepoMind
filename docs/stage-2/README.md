# Stage 2 measurements (2026-12-27)

All numbers come from real runs on this machine (Windows 10, Node 26.13, Postgres 17 + pgvector in Docker).
**Embeddings in these runs are fake** (`EMBEDDING_PROVIDER=fake`): `CLOUDFLARE_ACCOUNT_ID` was not set yet.
Download, filtering, parsing, import resolution, grouping and storage are real. Vector size (1024) is the same, so storage numbers carry over; embedding durations and Neurons do not.

## Demo repositories (`pnpm inspect:repo`, files `inspect-*.json`)

| Repo | License | Commit | Archive | Unpacked | Indexed files | Code files | Chunks | Modules (+tests) | Unresolved local imports |
|---|---|---|---|---|---|---|---|---|---|
| axios/axios (v1.x) | MIT | 3361181 | 1.70 MiB | 4.95 MiB | 505 / 1,500 | 292 | 2,691 | 13 + 1 | 1 / 413 (0.24 %) |
| honojs/hono (main) | MIT | e5918fd | 1.73 MiB | 5.02 MiB | 527 / 1,500 | 418 | 3,329 | 15 + 1 | 11 / 1,144 (0.96 %) |
| scrapy/scrapy (master) | BSD-3-Clause | 7fe6b3c | 1.61 MiB | 5.89 MiB | 673 / 1,500 | 539 | 7,050 | 15 + 1 | 0 / 2,510 (0 %) |

hono's unresolved imports point to `build/dts-plugins` (its `build/` folder is skipped as build output) and to a generated file that is not in the repo.

## Full pipeline (worker, real GitHub archives, fake embeddings)

| Repo | downloading | parsing | embedding* | analyzing | Files table | Chunks rows |
|---|---|---|---|---|---|---|
| axios | 1.5 s | 3.2 s | 16.3 s | 0.1 s | 1.4 MB | 20 MB |
| hono | 1.6 s | 3.5 s | 23.0 s | 0.1 s | 1.0 MB | 20 MB |
| scrapy | 2.1 s | 5.2 s | 70.4 s | 0.1 s | 2.1 MB | 43 MB |

\* fake embedding time is database writes only. Whole database after the three repos: 135 MB (chunks table with indexes 120 MB).

## Chunk line ranges (`pnpm verify:chunks 20`)

20 random chunks of the three repos compared with the original file fetched from raw.githubusercontent.com at the same commit: **20/20 match**.
A first run reported 19/20; the cause was the verifier (it added a trailing newline and stripped one from both sides, which fails when a window ends on a blank line). The stored chunk was identical to the source.

## Interruptions (`pnpm interrupt:demo`, file `interrupt-axios.json`)

Real worker process, hard kill (TerminateProcess) inside each stage, then a restart. Only the 2-minute stale-lease wait was shortened.

| Killed during | Duplicates | Texts sent | Unique inputs | Wasted |
|---|---|---|---|---|
| downloading | 0 | 2,691 | 2,691 | 0 |
| parsing | 0 | 2,691 | 2,691 | 0 |
| embedding | 0 | 2,755 | 2,691 | 64 (one batch in flight) |
| analyzing | 0 | 2,691 | 2,691 | 0 |

Graceful stop (SIGTERM) in each stage is covered by `tests/integration/pipeline-real.test.ts`: zero wasted inputs, no attempt spent.

## Windows / Linux (`pnpm fixture:digest`)

| Platform | Node | Digest |
|---|---|---|
| win32-x64 | 26.13.0 | 625d4132…b750db |
| linux-x64 (node:26-slim container) | 26.15.1 | 625d4132…b750db |

The gzip bytes of the generated fixture differ (zlib version); the extracted content and every derived result are identical.
