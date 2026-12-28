import { describe, expect, it } from "vitest";
import { FREE_LLM_MODELS } from "@/infrastructure/config";
import { claimsFor, judgeRequest, parseJudge, sample } from "../../scripts/lib/judge";

const item = {
  question: "How does X work?",
  answerable: true,
  facts: "X calls y() (a.js:1-3).",
  answer: "X calls y() [[c1]]. It retries twice [[c2]].\nSee also [[c1]].",
  refused: false,
  citations: [
    { id: "c1", path: "a.js", startLine: 1, endLine: 3, code: "function x() {\n  return y()\n}" },
    { id: "c2", path: "b.js", startLine: 4, endLine: 4, code: null },
  ],
};

describe("eval judge", () => {
  it("is blind: the prompt never names a model, a run or usage fields", () => {
    const { system, user } = judgeRequest(item);
    const text = `${system}\n${user}`;
    for (const m of [...FREE_LLM_MODELS, "gemini", "flash", "hydrogen", "inputTokens", "firstTextMs", "baseline"]) expect(text.toLowerCase()).not.toContain(m.toLowerCase());
    expect(user).toContain("<question>How does X work?</question>");
    expect(user).toContain("<claim>X calls y() [[c1]].</claim>");
    expect(user).toContain("(not available)");
  });

  it("finds the sentences that carry each marker", () => {
    const claims = claimsFor(item.answer);
    expect(claims.get("c1")).toEqual(["X calls y() [[c1]].", "See also [[c1]]."]);
    expect(claims.get("c2")).toEqual(["It retries twice [[c2]]."]);
  });

  it("parses the verdict and counts a skipped citation as unsupported", () => {
    const v = parseJudge('```json\n{"citations":[{"id":"c1","verdict":"supported","reason":"ok"}],"correctness":"partial","reason":"r"}\n```', ["c1", "c2"]);
    expect(v.correctness).toBe("partial");
    expect(v.citations).toEqual([
      { id: "c1", verdict: "supported", reason: "ok" },
      { id: "c2", verdict: "unsupported", reason: "no verdict from the judge" },
    ]);
    expect(() => parseJudge('{"citations":[],"correctness":"great"}', [])).toThrow(/schema/);
  });

  it("samples 30% deterministically", () => {
    const xs = Array.from({ length: 30 }, (_, i) => i);
    const a = sample(xs, 0.3, 5);
    expect(a).toHaveLength(9);
    expect(sample(xs, 0.3, 5)).toEqual(a);
    expect(sample(xs, 0.3, 6)).not.toEqual(a);
    expect(new Set(a).size).toBe(9);
  });
});
