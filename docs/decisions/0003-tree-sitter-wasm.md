# ADR-0003: Use web-tree-sitter (WASM) instead of native tree-sitter bindings

- Status: Proposed
- Date: 2026-12-26

## Decision
Parse TS/JS/Python with `web-tree-sitter` and prebuilt grammar `.wasm` files.

## Rationale
Native bindings need node-gyp builds that are fragile on Windows and new Node majors (Node 26 here). WASM runs the same everywhere, including the Docker image.

## Consequences
Slightly slower parsing (acceptable under the 1,500-file limit). Grammar/runtime ABI compatibility must be tested first in Stage 2.
