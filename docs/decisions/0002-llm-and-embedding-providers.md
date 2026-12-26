# ADR-0002: Anthropic for generation, Voyage voyage-code-4 for embeddings

- Status: **Superseded by [ADR-0006](0006-free-profile-gemini-cloudflare.md)** (2026-12-27)
- Date: 2026-12-26

> This model mix now survives only as the documented-but-unimplemented `paid` profile (plan §3.3).

## Decision
- Answers and repository analysis: `claude-opus-5-6` (effort `medium`).
- Query expansion: `claude-haiku-5-5` (effort `low`), falling back to the original question on failure.
- Embeddings: `voyage-code-4`, 1024 dims, `input_type` document/query, through a thin `fetch` client behind `EmbeddingProvider`.
- Model IDs live in env/config; `index_version` encodes embedding model + dims + chunker version.

## Rationale
Verified 2026-12-26 on the official pricing pages. voyage-code-4 is the current code-specific model ($0.12/MTok, 200M free tokens). Its multilingual support is not documented, so Turkish questions are expanded to English before retrieval.

## Consequences
Changing the embedding model requires re-indexing (new `index_version`). No LangChain-style framework.
