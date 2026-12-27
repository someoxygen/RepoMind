import { describe, expect, it } from "vitest";
import { type ChunkDraft, MAX_EMBEDDING_INPUT_CHARS, embeddingInput, embeddingInputWeight, fitEmbeddingInput, sliceLines } from "@/modules/indexing";

const PATH = "src/server/handler.ts";

/** A file of `count` lines, each `width` chars wide, plus the draft covering lines start..end. */
function draftOf(fileLines: string[], start: number, end: number, extra: Partial<ChunkDraft> = {}) {
  const file = fileLines.join("\n");
  const draft: ChunkDraft = { symbolName: "handle", symbolKind: "method", parentSymbol: "Server", startLine: start, endLine: end, content: sliceLines(file, start, end), ...extra };
  return { file, draft };
}

const line = (i: number, width = 100) => `  const v${i} = ${"x".repeat(Math.max(0, width - 14 - String(i).length))};`.padEnd(width, " ");

describe("embeddingInputWeight", () => {
  it("counts ASCII once and every non-ASCII UTF-16 unit three times", () => {
    expect(embeddingInputWeight("abc")).toBe(3);
    expect(embeddingInputWeight("ü")).toBe(3);
    expect(embeddingInputWeight("数据")).toBe(6);
    expect(embeddingInputWeight("😀")).toBe(6); // surrogate pair
  });
});

describe("estimateTokens", () => {
  it("uses the weight, so CJK text is estimated near 1 token per char", async () => {
    const { estimateTokens } = await import("@/infrastructure/embeddings");
    expect(estimateTokens(["a".repeat(4_000)])).toBe(1_300);
    expect(estimateTokens(["数".repeat(4_000)])).toBe(3_900);
  });
});

describe("fitEmbeddingInput", () => {
  it("keeps a chunk that fits untouched", () => {
    const { draft } = draftOf(Array.from({ length: 20 }, (_, i) => line(i)), 1, 20);
    const fit = fitEmbeddingInput(PATH, draft);
    expect(fit).toEqual({ chunks: [draft], skipped: [], split: false });
  });

  it("splits a too-long chunk at line boundaries, keeping symbol context and exact line ranges", () => {
    const fileLines = Array.from({ length: 400 }, (_, i) => line(i + 1));
    const { file, draft } = draftOf(fileLines, 51, 350); // 300 lines * 100 chars = 30k
    const fit = fitEmbeddingInput(PATH, draft);
    expect(fit.split).toBe(true);
    expect(fit.skipped).toEqual([]);
    expect(fit.chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of fit.chunks) {
      expect(c.symbolName).toBe("handle");
      expect(c.parentSymbol).toBe("Server");
      expect(c.symbolKind).toBe("method");
      expect(c.content).toBe(sliceLines(file, c.startLine, c.endLine));
      expect(embeddingInputWeight(embeddingInput(PATH, c.parentSymbol, c.symbolName, c.content))).toBeLessThanOrEqual(MAX_EMBEDDING_INPUT_CHARS);
    }
    // Consecutive, no gaps, no overlap, covering the whole original range.
    expect(fit.chunks[0]!.startLine).toBe(51);
    expect(fit.chunks.at(-1)!.endLine).toBe(350);
    for (let i = 1; i < fit.chunks.length; i++) expect(fit.chunks[i]!.startLine).toBe(fit.chunks[i - 1]!.endLine + 1);
  });

  it("counts the path and symbol header against the limit", () => {
    const fileLines = Array.from({ length: 10 }, (_, i) => line(i + 1));
    const { draft } = draftOf(fileLines, 1, 10);
    const header = embeddingInputWeight(embeddingInput(PATH, "Server", "handle", ""));
    const exact = header + draft.content.length;
    expect(fitEmbeddingInput(PATH, draft, exact).split).toBe(false);
    expect(fitEmbeddingInput(PATH, draft, exact - 1).split).toBe(true);
  });

  it("skips only a single line that cannot fit alone, keeping the lines around it with correct numbers", () => {
    const fileLines = Array.from({ length: 30 }, (_, i) => line(i + 1));
    fileLines[14] = `const zh = "${"数据处理".repeat(1_200)}";`; // line 15: weight > 14k
    const { file, draft } = draftOf(fileLines, 1, 30);
    const fit = fitEmbeddingInput(PATH, draft);
    expect(fit.skipped).toEqual([{ reason: "line_too_long", startLine: 15, endLine: 15 }]);
    expect(fit.chunks.map((c) => [c.startLine, c.endLine])).toEqual([
      [1, 14],
      [16, 30],
    ]);
    for (const c of fit.chunks) expect(c.content).toBe(sliceLines(file, c.startLine, c.endLine));
  });

  it("drops blank-only pieces without counting them as skipped", () => {
    const fileLines = ["", "", `x = "${"数".repeat(5_000)}"`, "", "", "y = 1"];
    const { draft } = draftOf(fileLines, 1, 6, { symbolName: null, parentSymbol: null, symbolKind: "code" });
    const fit = fitEmbeddingInput("notes.py", draft);
    expect(fit.skipped).toEqual([{ reason: "line_too_long", startLine: 3, endLine: 3 }]);
    expect(fit.chunks.map((c) => [c.startLine, c.endLine, c.content])).toEqual([[6, 6, "y = 1"]]);
  });
});
