# ADR-0004: Pin TypeScript 6.0.x

- Status: Proposed
- Date: 2026-12-26

## Context
npm `latest` is TypeScript 7.1.2 (native compiler). `typescript-eslint@8.77` and `eslint-config-next@16.5` declare `typescript: <6.1.0` as a peer dependency.

## Decision
Pin `typescript@~6.0` until typescript-eslint supports 7.x. Re-check at each stage.

## Consequences
Type-aware lint rules and module-boundary rules keep working; we miss TS 7's faster type-checking for now.
