# ADR-0001: Modular monolith with PostgreSQL as the only stateful service

- Status: Proposed
- Date: 2026-12-26

## Context
One developer maintains the project. It needs a web app, background indexing, vector search, full-text search, a job queue, rate limits and budget counters.

## Decision
One TypeScript codebase, two processes (`web` on Next.js, `worker` on Node). PostgreSQL + pgvector holds all state. The job queue uses `FOR UPDATE SKIP LOCKED` with heartbeats; the UI polls every 2 s.

## Consequences
- One database to back up and one Compose file for local and production.
- No Redis, no separate vector DB, no WebSocket.
- Queue throughput is limited, which is fine at portfolio scale.
