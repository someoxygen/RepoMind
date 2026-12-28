import { describe, expect, it } from "vitest";
import { mergeCitations } from "../../scripts/saved-answers";

const c = (id: string, path: string, s: number, e: number, valid = true) => ({ id, path, startLine: s, endLine: e, url: `https://github.com/o/r/blob/sha/${path}#L${s}-L${e}`, valid });

describe("saved answers: one citation list for TR and EN", () => {
  it("unions the valid citations, renumbers them and rewrites each text's markers", () => {
    const m = mergeCitations({
      tr: { answer: "A [[c1]] B [[c2]] C [[c3]].", citations: [c("c1", "a.ts", 1, 5), c("c2", "b.ts", 3, 4), c("c3", "x.ts", 9, 9, false)] },
      en: { answer: "B [[c1]] D [[c2]] A [[c3]].", citations: [c("c1", "b.ts", 3, 4), c("c2", "d.ts", 1, 2), c("c3", "a.ts", 1, 5)] },
    });
    expect(m.citations.map((x) => `${x.id}=${x.path}`)).toEqual(["c1=a.ts", "c2=b.ts", "c3=d.ts"]);
    expect(m.answer.tr).toBe("A [[c1]] B [[c2]] C .");
    expect(m.answer.en).toBe("B [[c2]] D [[c3]] A [[c1]].");
    expect(m.citations.every((x) => !("valid" in x))).toBe(true);
  });
});
