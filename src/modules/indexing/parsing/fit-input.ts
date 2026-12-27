import { inputWeight } from "@/infrastructure/embeddings";
import type { ChunkDraft } from "./chunker";
import { embeddingInput } from "./search-text";

/**
 * bge-m3 is called with truncate_inputs=false (8,192-token context); inputs
 * above this weight are split here, never cut. Weight = UTF-16 code units, with
 * every non-ASCII unit counted 3 times: code is ~3 chars/token (probe: 49k chars
 * = 16.8k tokens), but CJK and other scripts can be ~1 token/char.
 */
export const MAX_EMBEDDING_INPUT_CHARS = 12_000;

/** Why a chunk was left out of the index. Shown to users (translated). */
export const CHUNK_SKIP_REASONS = ["line_too_long", "provider_rejected"] as const;
export type ChunkSkipReason = (typeof CHUNK_SKIP_REASONS)[number];

/** Same weight the token estimate uses (infrastructure/embeddings inputWeight). */
export const embeddingInputWeight = inputWeight;

export interface SkippedRange {
  reason: ChunkSkipReason;
  startLine: number;
  endLine: number;
}

export interface FitResult {
  chunks: ChunkDraft[];
  skipped: SkippedRange[];
  /** True when the draft was split into smaller chunks. */
  split: boolean;
}

/**
 * Makes every embedding input fit: a chunk that is too long is split at line
 * boundaries into consecutive pieces that keep its symbol, kind and parent.
 * Each piece's content is exactly its line range of the file. A single line that
 * cannot fit even alone is dropped and reported; the rest of the chunk is kept.
 */
export function fitEmbeddingInput(path: string, draft: ChunkDraft, maxWeight: number = MAX_EMBEDDING_INPUT_CHARS): FitResult {
  const whole = embeddingInput(path, draft.parentSymbol, draft.symbolName, draft.content);
  if (embeddingInputWeight(whole) <= maxWeight) return { chunks: [draft], skipped: [], split: false };

  const budget = maxWeight - embeddingInputWeight(embeddingInput(path, draft.parentSymbol, draft.symbolName, ""));
  const lines = draft.content.split("\n");
  const chunks: ChunkDraft[] = [];
  const skipped: SkippedRange[] = [];

  let pieceStart = -1; // index into lines
  let pieceWeight = 0;
  const flush = (endIndex: number) => {
    if (pieceStart < 0) return;
    // Leading/trailing blank lines carry no meaning; a blank-only piece is dropped (not a skip).
    let s = pieceStart;
    let e = endIndex;
    while (s <= e && lines[s]!.trim() === "") s++;
    while (e >= s && lines[e]!.trim() === "") e--;
    if (s <= e) {
      chunks.push({ ...draft, startLine: draft.startLine + s, endLine: draft.startLine + e, content: lines.slice(s, e + 1).join("\n") });
    }
    pieceStart = -1;
    pieceWeight = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const w = embeddingInputWeight(lines[i]!);
    if (w > budget) {
      flush(i - 1);
      const line = draft.startLine + i;
      skipped.push({ reason: "line_too_long", startLine: line, endLine: line });
      continue;
    }
    const added = pieceStart < 0 ? w : pieceWeight + 1 + w; // +1 for the joining "\n"
    if (pieceStart >= 0 && added > budget) {
      flush(i - 1);
    }
    if (pieceStart < 0) {
      pieceStart = i;
      pieceWeight = w;
    } else {
      pieceWeight += 1 + w;
    }
  }
  flush(lines.length - 1);
  return { chunks, skipped, split: true };
}
