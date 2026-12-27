# Stage 3A — retrieval (2026-12-27)

Search only: no LLM is called, no Gemini key is used. Query vectors are real (`@cf/baai/bge-m3`) and cached; CI stays on the fake provider. Raw results: `evals/search/runs/`.

## 1. Fixes before search

**Resubmitting a failed snapshot requeues it** (plan §7.6). `submitRepository` now finds a `failed` snapshot of the same `(repo, sha, index_version)` and requeues the same job (`attempts = 0`, `last_completed_stage` kept, embeddings kept) unless its error is about the input itself (`ARCHIVE_TOO_LARGE`, `UNPACKED_TOO_LARGE`, `TOO_MANY_FILES`, `TEXT_TOO_LARGE`, `ARCHIVE_INVALID`, `REPO_NOT_FOUND`, `EMBEDDING_INPUT_TOO_LONG`, `EMBEDDING_DIMENSION_MISMATCH`). The per-IP limits still apply: the submit limits (5/min, 20/day) before GitHub is contacted, and a requeue counts as one of the 3 new indexes per IP per day. Tests: `tests/integration/submit.test.ts` ("resubmitting a failed snapshot").

**Live check of the tightened request packing** (`pnpm batching:probe`, budget ≤ 200 Neurons). Real axios chunks (`docs/zh/**` Chinese docs + `lib/**/*.js`), sorted and packed exactly like the embed stage; only the heaviest mixed requests were sent. No repository was re-indexed.

| Request | Texts (zh / en) | Longest input | Estimated padded tokens (budget 40,000, limit 60,000) | Result |
|---|---|---|---|---|
| 1 | 91 (19 / 72) | English, 1,349 chars | 39,949 | accepted |
| 2 | 66 (26 / 40) | English, 1,848 chars | 39,666 | accepted |
| 3 | 53 (25 / 28) | English, 2,279 chars | 39,273 | accepted |
| 4 | 22 (14 / 8) | **Chinese**, 2,999 chars (1,166 non-ASCII, weight 5,331) | 38,126 | accepted |

4 of 4 accepted, 0 refused, ≈ 170 Neurons (estimate). Request 4 is the case that was refused in the first Stage 2 run (a Chinese input is the longest one). Files: `docs/stage-3a/batching-probe-*.json`.

## 2. Question set

`evals/search/questions.json`, committed (`b287151`) before the first search. 20 questions over the three demo repos, each in Turkish and English (40 queries): 12 dev / 8 test, 5 docs questions (3 dev, 2 test), 15 code questions. Expected files were read from the code. The five Stage 2 axios questions are not reused. All tuning used the dev split only; the test split was run **once**, after the code and settings were final and every check had passed.

Metrics: Recall@5 = share of expected files in the top 5 (every question has one expected file, so it is the hit rate); MRR = 1 / rank of the expected file. A translation of the expected docs page counts as the same page.

## 3. How search works (`src/modules/search`)

1. **Candidates**, all filtered by `snapshot_id`:
   - vector: exact cosine scan (no ANN index, ADR-0005), 100 chunks;
   - FTS: `to_tsquery('simple', 'a:* | b | …')` with OR, ranked by `ts_rank_cd`, 100 chunks. Terms: stop words removed (TR + EN), code-like tokens kept and split (`RegExpRouter` → `regexprouter reg exp router`), Turkish suffixes after an apostrophe dropped (`token'ları` → `token`), light English stemming, prefix match for terms of 4+ letters, at most 24 terms, operators stripped (no injection). Terms found in more than 30 % of the snapshot's chunks are left out (corpus stop words such as the project's own name; `ts_rank_cd` has no IDF);
   - symbols: chunks whose symbol or parent symbol equals a query word or two joined words (`body limit` → `bodylimit`);
   - file names: files whose name (or folder, for `index.ts`/`__init__.py`) is covered by query words.
2. **RRF** (k = 60) over file ranks; the vector list counts twice. RRF is used for order only.
3. **File kinds** (`files.kind`): source, test, docs, config, from the path only. **Translations** of a docs page share `files.doc_group` (`docs/zh/pages/x.md` → `docs/pages/x.md`, `README.zh-CN.md` → `README.md`); one page per group is shown, in the question's language, else the base (English) page. axios has 50 pages × 4 languages.
4. **Priority** (`hybrid_priority`): the question type is detected without an LLM. A question asked from a user's point of view ("How do I…", "kurarım", "sınırlayabilirim") is *docs*, anything else is *code*. Scores are multiplied: code questions source 1 / docs 0.7 / test 0.6 / config 0.5; docs questions docs 1 / source 0.9 / test 0.6 / config 0.5. Nothing is removed.
5. **Context**: files in rank order (top 8), at most 3 chunks per file (best fused chunk score, then cosine), then up to 4 import neighbours of the top 3 files (both directions, source files first, one chunk each), all within a 10,000-token budget.

**Classification did not touch embeddings.** The new columns are filled at download time for new snapshots; existing snapshots were updated in place with `pnpm search:classify` (1,766 files). A checksum of every chunk id + vector + input hash was identical before and after for all five snapshots; an integration test asserts the same.

**Query embedding cache** (`query_embeddings`): key = SHA-256 of provider, model, dimensions and text; the text is not stored. Real calls reserve Neurons first and write a `usage_events` row without the text. 40 queries were embedded once (40 Neurons, p50 197 ms, p95 489 ms per call); every later run used the cache (1,816 hits).

## 4. Tuning (dev only)

A 72-point grid (`evals/search/runs/dev-03-grid-summary.json`): vector weight 1 / 1.5 / 2 / 3, term frequency cap off / 30 % / 10 %, `ts_rank_cd` normalization 0 / 1, three sets of kind weights. Many settings reached 100 % dev Recall@5 (24 queries only), so the middle of that plateau was taken (vector × 2, 30 %, normalization 0, medium kind weights), not the single best MRR. One heuristic was corrected during tuning, before the grid: the Turkish docs-question pattern matched passive forms (`ayarlanıyor`) and `örneklerden`, so two code questions were treated as docs questions. It now looks for first-person forms only.

## 5. Results

Recall@5 / MRR. **Dev** (24 queries; settings were tuned here):

| Method | All | TR | EN | Code | Docs |
|---|---|---|---|---|---|
| vector, raw (Stage 2 style, no grouping) | 54.2 % / 0.462 | 50.0 % / 0.450 | 58.3 % / 0.474 | 38.9 % / 0.320 | 100 % / 0.889 |
| vector only | 54.2 % / 0.470 | 50.0 % / 0.459 | 58.3 % / 0.481 | 38.9 % / 0.330 | 100 % / 0.889 |
| text only (FTS + symbols + names) | 45.8 % / 0.397 | 33.3 % / 0.298 | 58.3 % / 0.496 | 44.4 % / 0.396 | 50.0 % / 0.399 |
| hybrid (RRF) | 58.3 % / 0.488 | 50.0 % / 0.449 | 66.7 % / 0.527 | 50.0 % / 0.435 | 83.3 % / 0.646 |
| hybrid + file priority | **100 % / 0.650** | 100 % / 0.568 | 100 % / 0.732 | 100 % / 0.640 | 100 % / 0.681 |

**Test** (16 queries, run once):

| Method | All | TR | EN | Code | Docs |
|---|---|---|---|---|---|
| vector, raw | 93.8 % / 0.536 | 100 % / 0.573 | 87.5 % / 0.500 | 91.7 % / 0.493 | 100 % / 0.667 |
| vector only | 93.8 % / 0.547 | 100 % / 0.594 | 87.5 % / 0.500 | 91.7 % / 0.507 | 100 % / 0.667 |
| text only | 75.0 % / 0.547 | 62.5 % / 0.500 | 87.5 % / 0.594 | 75.0 % / 0.563 | 75.0 % / 0.500 |
| hybrid (RRF) | 87.5 % / 0.633 | 87.5 % / 0.575 | 87.5 % / 0.692 | 91.7 % / 0.670 | 75.0 % / 0.525 |
| hybrid + file priority | **87.5 % / 0.762** | 87.5 % / 0.766 | 87.5 % / 0.758 | 91.7 % / 0.797 | 75.0 % / 0.656 |

**Target (test Recall@5 ≥ 80 %) is met: 87.5 % (14 of 16).** Points to read with it:
- On test, vector-only has a higher recall (93.8 %) than the final method; the final method has the best MRR (0.762 vs 0.547), i.e. the expected file is higher when it is found. Dev is harder for vectors (54 %) than test (94 %): with 8–12 questions per split, one question moves a number by 6–8 points.
- **Docs questions**: on dev they did not get worse (100 %, same as vector-only; MRR 0.681 vs 0.889 for vector-only). On test one of four docs queries fell out of the top 5 (75 %, vector-only 100 %).
- Kind priority is the largest single gain (dev hybrid 58 % → 100 %, test MRR 0.633 → 0.762); without it, test files and translated docs fill the top 5 for code questions.

**Failed test queries** (no rule was added for them):

| Query | Rank (final) | Rank (vector only) | Cause |
|---|---|---|---|
| `axios-rate-limit-docs` TR "Node.js'te yükleme ve indirme bant genişliğini nasıl sınırlayabilirim?" | 8 | 1 | Only the vector list finds the page (rank 1). The FTS query is `nodejs:* \| node:* \| js \| yükleme:* \| …`: the Turkish words match nothing, so FTS ranks pages that mention Node.js. The seven files above it are found by both lists (vector 5–34 plus FTS), and RRF rewards that agreement over one strong vector hit. English terms from query expansion (Stage 3B) would let FTS find the page (the EN query ranks it 1st). |
| `scrapy-dupefilter` EN "How are already seen requests filtered out so they are not downloaded again?" | 16 | 2 | Only the vector list finds `dupefilters.py`. FTS (`already:* \| seen:* \| request:* \| filter:* \| download:*`) does match it through `filter` (from `RFPDupeFilter`), but `ts_rank_cd` counts occurrences, so chunks that repeat `request` and `download` fill the top 100. The name list misses it because `dupefilters` is one word. The files above it (request, downloader, engine) are found by three or four lists. |

## 6. Latency and snapshot boundary

Full pipeline (four candidate lists + context selection), cached query vectors, all 40 queries × 6 runs (first run discarded as warm-up), local Docker Postgres:

| Repo | Chunks | Searches | p50 | p95 | Max context |
|---|---|---|---|---|---|
| axios | 2,691 | 60 | 70 ms | 87 ms | 10,000 tokens |
| hono | 3,356 | 70 | 71 ms | 123 ms | 10,000 tokens |
| scrapy | 7,050 | 70 | 116 ms | 150 ms | 10,000 tokens |

A query embedding that is not cached adds one Cloudflare call (p50 197 ms, p95 489 ms here).

Snapshot boundary: `tests/integration/search.test.ts` indexes the same content at two commits (two snapshots with identical text and vectors) and checks, in all four modes, that every ranked file, every context chunk and every import neighbour belongs to the requested snapshot. Every SQL statement in the module filters by `snapshot_id`, including the neighbour join.

## 7. Neurons (2026-12-27, our estimate)

| Item | Neurons |
|---|---|
| Live batching check (4 requests) | ≈ 170 |
| Query embeddings (40 × 1) | 40 |
| **Stage 3A total** | **≈ 210** |

The quota counter for the day is 7,193 / 9,000 (Stage 2 runs + Stage 3A).

## 8. Commands

```bash
pnpm search <snapshotId> "question" [--mode vector|text|hybrid|hybrid_priority]   # ranked files + context, no LLM
pnpm search:classify [snapshotId] [--force]       # update files.kind/doc_group/doc_lang in place
EMBEDDING_PROVIDER=cloudflare pnpm eval:search --split dev|test|all [--tuning t.json] [--latency 5] [--out r.json]
EMBEDDING_PROVIDER=cloudflare pnpm batching:probe <axiosSnapshotId> [--requests 3] [--longest-chinese] [--dry-run]
```
