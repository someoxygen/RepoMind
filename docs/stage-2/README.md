# Stage 2 measurements (2026-12-27)

All numbers come from real runs on this machine (Windows 10, Node 26.13, Postgres 17 + pgvector in Docker).
**Embeddings are real** since the acceptance run: Cloudflare Workers AI `@cf/baai/bge-m3`, 1024 dimensions, `index_version` `v1|cloudflare:@cf/baai/bge-m3|1024|chunker-v2`.
Neuron figures on our side are **estimates** (the API does not report usage): `ceil(tokens × 1,075 / 1M)` per request, tokens = weight/4 × 1.3 (weight: non-ASCII counted 3×), reserved on the padded size (see below).

## Embedding probe (`pnpm embeddings:probe`, about 40 Neurons)

| Check | Result |
|---|---|
| Authentication, single input | HTTP 200, `shape [1, 1024]`, **1024 dimensions** |
| Batch of 100 | 100 vectors, 681 ms |
| Batch of 101 | **accepted** (the docs say 100); we keep 100 as our own cap |
| 12,000-char input (our maximum, ~3,900 est. tokens) | accepted; changing only the last line changes the vector (cosine 0.9972): not truncated |
| 40,000-char input | HTTP 400, code 8007, "Sequence too long" (16,803 > 8,192 tokens): rejected, not truncated |
| 3,990 CJK chars (weight 11,970, the maximum) | accepted |

**Per-request limit found in the real run** (not in the docs): every input is padded to the longest one in the request, and `texts × longest` must stay ≤ **60,000 tokens** (HTTP 400, code 8007, "Max context reached"). Verified with 30 one-word inputs + one ~2,100-token input: refused at 65,255 tokens. Requests are now packed shortest-first (by UTF-8 bytes) to a budget of 40,000 estimated padded tokens; a refused request is halved, and an input refused alone is skipped and counted (`provider_rejected`), so the job never stops on size.

## Real-embedding indexing (one worker, in order: fixture, axios, hono, scrapy)

Run: 2026-12-27 13:46:28 → 13:53:49 UTC (**7 min 21 s** for the three repos; fixture 1.3 s before). Every job finished in **1 attempt**. **429 responses: 0.**

| Repo | Commit | Files | Chunks (= vectors) | download | parse | embedding | analyze | Job wall time | Requests ok | Size refusals (halved) | Neurons, accepted requests | Estimate before the run |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fixture | f1x7ure | 25 | 38 | 0.05 s | 0.1 s | 1.0 s | 0.05 s | 1.3 s | 1 | 0 | 4 | – |
| axios/axios | 3361181 | 505 | 2,691 | 1.7 s | 2.5 s | 92.7 s | 0.05 s | 92.7 s* | 64 | 17 | 1,520 | 1,528 |
| honojs/hono | e5918fd | 538 | 3,356 | 2.7 s | 5.6 s | 95.6 s | 0.07 s | 100.3 s | 64 | 10 | 1,398 | 1,401 |
| scrapy/scrapy | 7fe6b3c | 673 | 7,050 | 1.6 s | 4.0 s | 247.9 s | 0.09 s | 248.1 s* | 118 | 4 | 2,302 | 2,303 |

\* resumed after `parsing` (download and parse times are from the first attempt, see below).
Chunk counts equal `pnpm inspect:repo` (dry run) exactly; no chunk was split or skipped in these repos. `pnpm verify:chunks 20` on the real snapshots: **20/20** match the source at their commit.

**What went wrong first, and how it was handled.** The first attempt sent hash-ordered batches of 64 and hit the padded 60,000-token limit on every large batch: 7 requests refused, axios used its 3 attempts (`failed`), hono and scrapy 2 each. The worker was stopped, batching was fixed, and the jobs were requeued with the new `pnpm job:retry <snapshotId>` (hono with `--from downloading` because of the filter fix below). Existing vectors were kept. In the successful run 31 requests (11 %) were still refused for size, mostly axios's Chinese docs (`docs/zh/**`, 47,515 non-ASCII chars, ~1 token per char while the estimate assumed ~0.33). They were halved and succeeded. Since then the token estimate uses the weight, the budget is 40,000 (was 48,000), batches are sorted by bytes, and every refusal logs the real token count next to our estimate. **This tightened setup has not been exercised against the API yet** (it would cost another ~5,300 Neurons); with it, `inspect:repo` now estimates axios 1,566, hono 1,397, scrapy 2,301 Neurons for a fresh index.

### Neurons for 2026-12-27 (UTC) — the value to compare with the Cloudflare dashboard

| Item | Requests | Neurons (our estimate) |
|---|---|---|
| Accepted indexing requests (fixture + three repos, both runs) | 248 | **5,245** (padded basis; ≈ 5,130 on real-token estimates) |
| Probes, vector eval, manual reproductions (not in `usage_events`) | ~10 | ≈ 100 |
| **Expected on the dashboard if only accepted requests are billed** | | **≈ 5,350** |
| Refused requests (HTTP 400, size) | 38 | 1,738 if they are billed (unknown) |
| Our quota counter (`quota_counters`, limit 9,000) | | 6,983 (counts refused requests as used; excludes probes) |

Compare the dashboard's **Workers AI → Neurons for 27 Dec 2026** with **≈ 5,350**. About 7,100 means refused requests are billed too; a much higher value means padding is billed (then the padded basis, which we reserve, is the right one).

## Vector-only retrieval on axios (`pnpm eval:vector`, no LLM, no full-text)

Expected files were chosen from the code before any search ([`vector-eval-axios.questions.json`](vector-eval-axios.questions.json)); files are ranked by their best chunk (exact cosine). Full output: [`vector-eval-axios.json`](vector-eval-axios.json). **Top-5: 8/10 (TR 4/5, EN 4/5); top-1: 4/10** (TR 1, EN 3). Queries cost about 1 Neuron.

| # | Lang | Question | Expected file | Rank | Top 5 files (best chunk cosine) |
|---|---|---|---|---|---|
| 1 | TR | Bir isteği iptal etmek için kullanılan iptal token'ı nasıl çalışıyor? | `lib/cancel/CancelToken.js` | **1** | **`lib/cancel/CancelToken.js`** 0.711<br>`README.md` 0.671<br>`docs/fr/pages/advanced/cancellation.md` 0.669<br>`docs/pages/advanced/cancellation.md` 0.668<br>`index.d.ts` 0.667 |
| 1 | EN | How does the cancel token used to cancel a request work? | `lib/cancel/CancelToken.js` | **2** | `README.md` 0.744<br>**`lib/cancel/CancelToken.js`** 0.734<br>`docs/pages/advanced/cancellation.md` 0.726<br>`docs/es/pages/advanced/cancellation.md` 0.707<br>`tests/browser/cancelToken.browser.test.js` 0.703 |
| 2 | TR | İstek ve yanıt interceptor'ları nasıl ekleniyor ve kaldırılıyor? | `lib/core/InterceptorManager.js` | **5** | `docs/pages/advanced/interceptors.md` 0.716<br>`docs/es/pages/advanced/interceptors.md` 0.710<br>`README.md` 0.705<br>`docs/fr/pages/advanced/interceptors.md` 0.701<br>**`lib/core/InterceptorManager.js`** 0.673 |
| 2 | EN | How are request and response interceptors added and removed? | `lib/core/InterceptorManager.js` | **16** | `docs/pages/advanced/interceptors.md` 0.725<br>`docs/fr/pages/advanced/interceptors.md` 0.719<br>`docs/es/pages/advanced/interceptors.md` 0.699<br>`README.md` 0.691<br>`tests/browser/interceptors.browser.test.js` 0.683 |
| 3 | TR | İki yapılandırma nesnesi tek bir yapılandırmada nasıl birleştiriliyor? | `lib/core/mergeConfig.js` | **2** | `tests/unit/core/mergeConfig.test.js` 0.519<br>**`lib/core/mergeConfig.js`** 0.503<br>`tests/unit/utils/merge.test.js` 0.494<br>`tests/unit/core/paramsMerge.test.js` 0.484<br>`tests/unit/prototypePollution.test.js` 0.470 |
| 3 | EN | How are two config objects merged into one config? | `lib/core/mergeConfig.js` | **1** | **`lib/core/mergeConfig.js`** 0.738<br>`tests/unit/core/mergeConfig.test.js` 0.703<br>`tests/unit/prototypePollution.test.js` 0.614<br>`scripts/benchmark-merge-config.js` 0.611<br>`docs/pages/advanced/api-reference.md` 0.601 |
| 4 | TR | Yanıtın durum koduna göre promise nasıl çözülüyor ya da reddediliyor? | `lib/core/settle.js` | **2** | `tests/unit/core/settle.test.js` 0.665<br>**`lib/core/settle.js`** 0.658<br>`tests/browser/requests.browser.test.js` 0.658<br>`lib/core/Axios.js` 0.643<br>`tests/browser/interceptors.browser.test.js` 0.625 |
| 4 | EN | How is the promise resolved or rejected based on the response status code? | `lib/core/settle.js` | **1** | **`lib/core/settle.js`** 0.678<br>`tests/unit/core/settle.test.js` 0.677<br>`tests/browser/requests.browser.test.js` 0.674<br>`lib/core/Axios.js` 0.641<br>`tests/browser/settle.browser.test.js` 0.630 |
| 5 | TR | Ham yanıt başlıkları metni bir nesneye nasıl ayrıştırılıyor? | `lib/helpers/parseHeaders.js` | **37** | `docs/fr/pages/advanced/header-methods.md` 0.550<br>`docs/fr/pages/advanced/api-reference.md` 0.533<br>`docs/es/pages/advanced/header-methods.md` 0.529<br>`docs/fr/pages/advanced/headers.md` 0.518<br>`tests/module/esm/tests/helpers/esm-index.ts` 0.517 |
| 5 | EN | How is the raw response header string parsed into an object? | `lib/helpers/parseHeaders.js` | **1** | **`lib/helpers/parseHeaders.js`** 0.658<br>`README.md` 0.642<br>`tests/unit/adapters/http.test.js` 0.633<br>`sandbox/server.js` 0.629<br>`index.d.ts` 0.613 |

Observations: docs pages (`docs/**`, including translations) and tests often outrank the implementation, which is expected for vector-only search and is what Stage 3's full-text leg and RRF are for. The two misses are EN "interceptors" (rank 16: the docs pages in three languages, README and tests come first) and TR "headers" (rank 37: French docs win; the EN version is rank 1). TR is weaker at top-1 (1/5 vs 3/5); in TR the tests file is often first, the implementation second.

## Unresolved imports in hono (11 before, 1 now)

| Import (file:line) | Cause | Ours? |
|---|---|---|
| `vite.config.ts:5 ./build/dts-plugins` and 9 × `adapters/*/vite.config.ts:2 ../../build/dts-plugins` | `build/dts-plugins.ts` is a hand-written source file, but our filter skipped every `build/` folder as build output | **Yes — fixed**: TypeScript sources (`.ts/.tsx/.mts/.cts`, not `.d.ts`) under `build/` are kept (compilers never emit `.ts`); compiled `.js`, `.d.ts` and Python `build/lib` copies stay skipped. All 10 now resolve (10 dependency edges to `build/dts-plugins.ts`); hono has 538 files instead of 527. |
| `perf-measures/type-check/client.ts:2 ./generated/app` | The file is produced by `perf-measures/type-check/scripts/generate-app.ts`; `perf-measures/type-check/.gitignore` lists `generated`, so it is not in the repository | No — documented |

## Long embedding inputs

`EMBEDDING_INPUT_TOO_LONG` no longer stops a job. At parse time a chunk whose embedding input (path + symbol + content) is heavier than 12,000 (non-ASCII counted 3×) is split at line boundaries into consecutive chunks that keep the symbol, kind and parent and have exact line ranges. A single line heavier than the limit on its own is skipped and counted (`line_too_long`, with `path:line` examples); the snapshot page lists "Skipped code pieces". The three demo repos have none; tests cover both cases (`tests/unit/fit-input.test.ts`, `tests/integration/pipeline-real.test.ts`, `tests/e2e/indexing.spec.ts`). The chunker version is now `chunker-v2`.

## Demo repositories (`pnpm inspect:repo`, files `inspect-*.json`)

| Repo | License | Commit | Archive | Unpacked | Indexed files | Code files | Chunks | Modules (+tests) | Unresolved local imports |
|---|---|---|---|---|---|---|---|---|---|
| axios/axios (v1.x) | MIT | 3361181 | 1.70 MiB | 4.95 MiB | 505 / 1,500 | 292 | 2,691 | 13 + 1 | 1 / 413 (0.24 %) |
| honojs/hono (main) | MIT | e5918fd | 1.73 MiB | 5.02 MiB | 538 / 1,500 | 429 | 3,356 | 15 + 1 | 1 / 1,145 (0.09 %) |
| scrapy/scrapy (master) | BSD-3-Clause | 7fe6b3c | 1.61 MiB | 5.89 MiB | 673 / 1,500 | 539 | 7,050 | 15 + 1 | 0 / 2,510 (0 %) |

## Storage

After the real-embedding run and removal of the three fake-embedding demo snapshots (`VACUUM FULL`): whole database **126 MB** (chunks with indexes 112 MB, files 5 MB); chunk rows: axios 20 MB, hono 21 MB, scrapy 43 MB. Within the 700 MB Neon target.
Removed (with permission, after the real snapshots were ready and their counts verified): fake-embedding demo snapshots `70c4cb13-da51-43b5-b12d-63bcbb66ace1` (axios), `93f0838f-4688-4cb3-b085-a8b59bc4c5c3` (hono), `a816b4c8-4b88-482e-8cf6-42a7ec41460e` (scrapy). The fake fixture snapshot was kept.

## Earlier Stage 2 checks (fake embeddings; the provider does not affect them)

### Chunk line ranges (`pnpm verify:chunks 20`)

20 random chunks of the three repos compared with the original file fetched from raw.githubusercontent.com at the same commit: **20/20 match**.
A first run reported 19/20; the cause was the verifier (it added a trailing newline and stripped one from both sides, which fails when a window ends on a blank line). The stored chunk was identical to the source.

### Interruptions (`pnpm interrupt:demo`, file `interrupt-axios.json`)

Real worker process, hard kill (TerminateProcess) inside each stage, then a restart. Only the 2-minute stale-lease wait was shortened.

| Killed during | Duplicates | Texts sent | Unique inputs | Wasted |
|---|---|---|---|---|
| downloading | 0 | 2,691 | 2,691 | 0 |
| parsing | 0 | 2,691 | 2,691 | 0 |
| embedding | 0 | 2,755 | 2,691 | 64 (one batch in flight) |
| analyzing | 0 | 2,691 | 2,691 | 0 |

Graceful stop (SIGTERM) in each stage is covered by `tests/integration/pipeline-real.test.ts`: zero wasted inputs, no attempt spent.

### Windows / Linux (`pnpm fixture:digest`)

| Platform | Node | Digest |
|---|---|---|
| win32-x64 | 26.13.0 | 625d4132…b750db |
| linux-x64 (node:26-slim container) | 26.15.1 | 625d4132…b750db |

The gzip bytes of the generated fixture differ (zlib version); the extracted content and every derived result are identical.
