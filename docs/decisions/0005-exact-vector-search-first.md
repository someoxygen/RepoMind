# ADR-0005: Exact vector search, no ANN index at first

- Status: Proposed
- Date: 2026-12-26

## Decision
Search with `WHERE snapshot_id = $1 ORDER BY embedding <=> $q LIMIT k` and no HNSW/IVFFlat index.

## Rationale
A snapshot holds about 1K–20K chunks. With a filter that selective, a full scan of one snapshot should be fast, and approximate indexes can drop results when filtering.

## Revisit when
Measured p95 vector query latency exceeds 150 ms on the largest demo repo.
