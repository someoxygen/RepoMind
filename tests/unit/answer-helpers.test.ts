import { describe, expect, it } from "vitest";
import { CitationParser, capHistory, isOverviewQuestion, parseTerms, searchTextFor, stripMarkers } from "@/modules/answer";
import { BLOCKED_COUNTRIES, regionDecision } from "@/modules/usage";
import { githubBlobUrl } from "@/contracts/ask";
import { estimateTokens } from "@/infrastructure/embeddings";

const run = (deltas: string[], ids = ["c1", "c2", "c3"]) => {
  const p = new CitationParser(new Set(ids));
  const pieces = [...deltas.flatMap((d) => p.push(d)), ...p.end()];
  const text = pieces.map((x) => (x.type === "text" ? x.text : x.type === "cite" ? `<${x.id}>` : x.type === "no_evidence" ? "<none>" : "")).join("");
  return { text, parser: p, pieces };
};

describe("citation parser (plan §9.3)", () => {
  it("keeps valid markers, even when split anywhere across deltas", () => {
    const whole = "A [[c1]] B [[c2, c3]] C";
    for (let i = 1; i < whole.length; i++) expect(run([whole.slice(0, i), whole.slice(i)]).text).toBe("A <c1> B <c2><c3> C");
    expect(run(whole.split("")).text).toBe("A <c1> B <c2><c3> C");
  });
  it("removes unknown ids, empty and unterminated markers", () => {
    const r = run(["x [[c9]] y [[]] z [[c1, c77]] [[c"]);
    expect(r.text).toBe("x y z <c1>");
    expect(r.parser.dropped).toEqual(["c9", "[[]]", "c77", "[[c"]);
  });
  it("removing a marker does not leave a space before punctuation", () => {
    expect(run(["No information here [[c9]]. Next [[c1]] ok"]).text).toBe("No information here. Next <c1> ok");
    expect(run(["a [[c9]] b"]).text).toBe("a b");
    expect(run(["a [[c9]]b"]).text).toBe("a b");
  });
  it("first use of an id is marked once", () => {
    const r = run(["[[c1]] and [[c1]] again"]);
    expect(r.pieces.filter((p) => p.type === "cite").map((p) => (p as { first: boolean }).first)).toEqual([true, false]);
  });
  it("leaves non-marker brackets alone (code such as a[[0]] or [[x]] with symbols)", () => {
    expect(run(["const m = a[[0]].b; [[not-a-marker!]]"]).text).toBe("const m = a.b; [[not-a-marker!]]");
    expect(run(["matrix[[i, j]]"]).text).toBe("matrix");
    expect(run(["see [ link ] and [x"]).text).toBe("see [ link ] and [x");
  });
  it("[[no_evidence]] sets the flag and is not shown", () => {
    const r = run(["Not in the sources ", "[[no_", "evidence]]."]);
    expect(r.text).toBe("Not in the sources<none>.");
    expect(r.parser.noEvidence).toBe(true);
  });
  it("stripMarkers cleans history text", () => {
    expect(stripMarkers("It uses x [[c3]] and y [[c1, c2]].")).toBe("It uses x and y .");
  });
});

describe("region policy (plan §8.1)", () => {
  it("blocks the EEA, Switzerland, the UK and unknown countries; allows others", () => {
    expect(BLOCKED_COUNTRIES.size).toBe(27 + 3 + 2);
    for (const c of ["DE", "FR", "IE", "NO", "IS", "LI", "CH", "GB", "de"]) expect(regionDecision("header", c)).toMatchObject({ allowed: false, reason: "blocked_country" });
    for (const c of [null, "", "XX", "T1", "EU", "ZZ", "123"]) expect(regionDecision("header", c)).toMatchObject({ allowed: false, reason: "unknown_country" });
    for (const c of ["TR", "US", "JP", "BR", "UA", "RS"]) expect(regionDecision("header", c)).toMatchObject({ allowed: true, country: c });
  });
  it("REGION_CHECK=strict (production, no country source) refuses everything, whatever a client sends", () => {
    for (const c of [null, "TR", "US", "DE"]) expect(regionDecision("strict", c)).toEqual({ allowed: false, reason: "unknown_country", country: null });
  });
  it("REGION_CHECK=off (local only) allows everything", () => {
    expect(regionDecision("off", null).allowed).toBe(true);
    expect(regionDecision("off", "DE").allowed).toBe(true);
  });
});

describe("history, follow-ups and overview", () => {
  it("caps history to 6 turns and 4K tokens and drops a leading answer", () => {
    const h = Array.from({ length: 8 }, (_, i) => [
      { role: "user" as const, content: `q${i}` },
      { role: "assistant" as const, content: `a${i} [[c1]]` },
    ]).flat();
    const capped = capHistory(h);
    expect(capped.filter((x) => x.role === "user").map((x) => x.content)).toEqual(["q2", "q3", "q4", "q5", "q6", "q7"]);
    expect(capped.every((x) => !x.content.includes("[[c"))).toBe(true);
    // Each item is cut to 4,000 characters; the total stays under 4K tokens, newest first.
    const long = Array.from({ length: 6 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `${i} ${"wörd ".repeat(1_500)}` }));
    const kept = capHistory([...long, { role: "user", content: "newest" }]);
    expect(kept.at(-1)!.content).toBe("newest");
    expect(kept.length).toBeLessThan(long.length + 1);
    expect(kept.reduce((n, x) => n + estimateTokens([x.content]), 0)).toBeLessThanOrEqual(4_000);
    expect(kept.every((x) => x.content.length <= 4_000)).toBe(true);
    expect(capHistory([{ role: "assistant", content: "orphan" }])).toEqual([]);
  });
  it("short follow-ups are searched with the previous question", () => {
    const h = [{ role: "user", content: "How does compose run middleware?" }];
    expect(searchTextFor("Peki bu nerede çağrılıyor?", h)).toBe("How does compose run middleware?\nPeki bu nerede çağrılıyor?");
    expect(searchTextFor("A long, self-contained question with many words about the router and the context object in detail", h)).not.toContain("compose");
    expect(searchTextFor("Where is it called?", [])).toBe("Where is it called?");
  });
  it("detects overview questions in TR and EN", () => {
    for (const q of ["What does this repository do?", "Give me an overview of the architecture", "Bu proje ne işe yarıyor?", "Ana modüller neler?", "Projenin mimarisi nasıl?"]) expect(isOverviewQuestion(q)).toBe(true);
    for (const q of ["How does the router match a path?", "Retry nasıl çalışıyor?"]) expect(isOverviewQuestion(q)).toBe(false);
  });
  it("expansion terms: JSON only, short, deduplicated", () => {
    expect(parseTerms('{"terms":["maxRedirects","redirect","redirect","<script>","a"]}')).toEqual(["maxRedirects", "redirect"]);
    expect(parseTerms("not json")).toEqual([]);
    expect(parseTerms('```json\n{"terms":["DEPTH_LIMIT"]}\n```')).toEqual(["DEPTH_LIMIT"]);
  });
  it("GitHub links are pinned to the commit and encode each path segment", () => {
    expect(githubBlobUrl("axios", "axios", "abc", "lib/core/Axios.js", { start: 10, end: 20 })).toBe("https://github.com/axios/axios/blob/abc/lib/core/Axios.js#L10-L20");
    expect(githubBlobUrl("o", "n", "abc", "docs/my file#1.md", { start: 3, end: 3 })).toBe("https://github.com/o/n/blob/abc/docs/my%20file%231.md#L3");
  });
});
