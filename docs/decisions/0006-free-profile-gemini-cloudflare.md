# ADR-0006: Profiles, free-tier Gemini via ModelRouter, Cloudflare bge-m3 embeddings

- Status: Accepted
- Date: 2026-12-27
- Supersedes: ADR-0002

## Decision
- Three profiles, resolved only in `src/infrastructure/config`: `fake` (default in dev/CI, no keys, no network), `free` (default live), `paid` (documented only).
- Free profile generation goes through `ModelRouter` with task chains:
  `answer`: `gemini-4-hydrogen` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`;
  `analyze`: `gemini-4-hydrogen` → `gemini-3.5-flash-lite`; `expand`: `gemini-3.1-flash-lite`.
- Embeddings: Cloudflare Workers AI `@cf/baai/bge-m3` (1024 dims expected; verified at startup).
- Gemini calls use the Interactions API with `store: false` and never `previous_interaction_id`.
- A startup allowlist rejects any model outside the profile. Groq and `gemini-3.8-flash` are not allowed. The router never switches to a paid model.
- Fallback only on 429/503/timeout and only before the first text chunk. A daily cooldown (until Pacific midnight) only on an explicit `quota_exceeded` code; a 429 without a code triggers a 60 s cooldown plus a single probe, escalating to 1 h after 3 consecutive failures at least 60 s apart.
- Quotas are per-model request/token counters with atomic reservations; no dollar budget.

## Rationale
The project must run at zero cost. Free-tier data may be used by Google for product improvement and reviewed by humans, so a region check (EEA/CH/UK/unknown → saved answers only) and a user notice are required.

## Consequences
- Free quotas are not published; values come from env and must be updated from AI Studio.
- bge-m3 is general-purpose, not code-specific; hybrid search and eval compensate.
- Local and live share one Google project (billing disabled), so Google's 429 is the final authority.
