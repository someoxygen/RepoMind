import { describe, expect, it } from "vitest";
import { answerSystemV2 } from "@/modules/answer/prompts/answer.v2";
import { answerSystemV3, answerUserMessageV3 } from "@/modules/answer/prompts/answer.v3";
import { assignsPattern, definedIn, nameWords, rankSettings, settingReads } from "@/modules/answer/defaults";

describe("setting reads (answer.v3)", () => {
  it("finds option fields read in JS/TS, destructured options and Python settings lookups", () => {
    const js = [
      "const legacy = transitional && transitional.legacyInterceptorReqResOrdering;",
      "if (config.validateStatus) run();",
      "const { strict, ...rest } = options",
      "config.headers.forEach(fn)",
    ].join("\n");
    expect(settingReads(js)).toEqual(expect.arrayContaining(["legacyInterceptorReqResOrdering", "validateStatus", "strict"]));
    expect(settingReads(js)).not.toContain("forEach");
    expect(settingReads(js)).not.toContain("rest");
    const py = 'if not crawler.settings.getbool("ROBOTSTXT_OBEY"):\n    raise NotConfigured\nn = settings["CONCURRENT_REQUESTS"]';
    expect(settingReads(py)).toEqual(["ROBOTSTXT_OBEY", "CONCURRENT_REQUESTS"]);
  });

  it("ranks names a branch depends on and that match the question above other fields", () => {
    const chunk = {
      content: ["const url = config.url;", "const order = config.transitional && config.transitional.retryOrdering;", "if (order) { chain.unshift(x) } else { chain.push(x) }", "send(config.method)"].join("\n"),
    };
    expect(rankSettings([chunk], "In which order do retries run by default?")[0]).toBe("retryOrdering");
    // Turkish question without an English word in common: the branch still ranks it first.
    expect(rankSettings([chunk], "Varsayılan sıra nedir?")).toContain("retryOrdering");
    expect(nameWords("legacyInterceptorReqResOrdering")).toEqual(["legacy", "interceptor", "req", "res", "ordering"]);
    expect(nameWords("ROBOTSTXT_OBEY")).toEqual(["robotstxt", "obey"]);
  });

  it("a definition shows a value: literals and functions count; calls, variables, types and comments do not", () => {
    const yes = ["  legacyInterceptorReqResOrdering: true,", "ROBOTSTXT_OBEY = False", "  timeout: 0,", "  validateStatus: function validateStatus(status) {", "function f({ strict = true } = {}) {}", "this.x = strict ?? true"];
    for (const line of yes) expect(definedIn([{ content: line }], line.includes("strict") ? "strict" : line.trim().split(/[\s:=]/)[0]!)).toBe(true);
    const no = ["  legacyInterceptorReqResOrdering: validators.transitional(validators.boolean),", "const legacyInterceptorReqResOrdering = transitional && transitional.legacyInterceptorReqResOrdering;", "  legacyInterceptorReqResOrdering?: boolean;", "// legacyInterceptorReqResOrdering: true", "if (legacyInterceptorReqResOrdering == true) {}"];
    for (const line of no) expect(definedIn([{ content: line }], "legacyInterceptorReqResOrdering"), line).toBe(false);
    expect(assignsPattern("a.b").source).toContain("a\\.b");
  });
});

describe("answer.v3 prompt", () => {
  const base = { repo: "o/r", commitSha: "abcdef1234567890", lang: "en" as const };
  it("adds the default and docs-vs-code rules to code and docs questions, not to overview questions", () => {
    const code = answerSystemV3({ ...base, intent: "code" });
    expect(code).toContain("10. Options and settings");
    expect(code).toContain("do not guess it");
    expect(code).toContain("is not the library's default");
    expect(code).toContain("11. When docs or README seem to disagree");
    // v2's unconditional "code is right" sentence is replaced (the replace must have matched).
    expect(answerSystemV2({ ...base, intent: "code" })).toContain("the source code is right: describe the code");
    expect(code).not.toContain("the source code is right: describe the code");
    expect(code).toContain("rule 11 applies");
    expect(answerSystemV3({ ...base, intent: "docs" })).toContain("10. Options and settings");
    expect(answerSystemV3({ ...base, intent: "overview" })).not.toContain("10. Options and settings");
  });

  it("marks setting-default sources with defines and keeps the v2 data blocks", () => {
    const user = answerUserMessageV3({
      ...base, intent: "code", question: "q", history: [], layout: undefined,
      sources: [
        { id: "c1", path: "lib/core.js", startLine: 1, endLine: 2, content: "if (config.x) a()", kind: "source" },
        { id: "c2", path: "lib/defaults.js", startLine: 1, endLine: 3, content: "x: true", kind: "source", defines: ["x", 'y"><b'] },
      ],
    });
    expect(user).toContain('<source id="c1" kind="source" path="lib/core.js"');
    expect(user).toContain('<source id="c2" kind="source" defines="x,yb" path="lib/defaults.js"');
  });
});
