import { estimateTokens } from "@/infrastructure/embeddings";

/**
 * Picks the next embedding request from inputs sorted by length (shortest first).
 * Cloudflare pads every input to the longest one in the request, so the cost
 * that must fit is `count x longest`, not the sum. Sorting keeps similar
 * lengths together, which keeps padding (and waste) small. At least one input
 * is always taken: a single input is bounded by the input-weight limit.
 */
export function packBatch<T extends { text: string }>(sorted: readonly T[], maxTexts: number, maxPaddedTokens: number | undefined): T[] {
  const out: T[] = [];
  let longest = 0;
  for (const item of sorted) {
    if (out.length >= maxTexts) break;
    const tokens = estimateTokens([item.text]);
    const nextLongest = Math.max(longest, tokens);
    if (out.length > 0 && maxPaddedTokens !== undefined && (out.length + 1) * nextLongest > maxPaddedTokens) break;
    out.push(item);
    longest = nextLongest;
  }
  return out;
}

/** Estimated tokens the provider processes for one request, padding included. */
export function paddedTokens(texts: readonly string[]): number {
  return texts.length === 0 ? 0 : texts.length * Math.max(...texts.map((t) => estimateTokens([t])));
}
