import { describe, expect, it } from "vitest";
import { classifyFile } from "@/modules/indexing";
import { MAX_TERMS, buildTsQuery, detectQueryIntent, detectQueryLang, queryTerms, stem } from "@/modules/search";

describe("classifyFile", () => {
  it.each([
    ["lib/core/settle.js", "source"],
    ["src/router/reg-exp-router/router.ts", "source"],
    ["scrapy/downloadermiddlewares/retry.py", "source"],
    ["src/helper/testing/index.ts", "source"], // a helper named "testing" is product code
    ["build/dts-plugins.ts", "source"],
    ["tests/unit/core/settle.test.js", "test"],
    ["src/compose.test.ts", "test"],
    ["tests/test_downloadermiddleware_retry.py", "test"],
    ["conftest.py", "test"],
    ["benchmarks/routers/src/bench.mts", "test"],
    ["runtime-tests/deno/middleware.test.tsx", "test"],
    ["README.md", "docs"],
    ["docs/topics/item-pipeline.rst", "docs"],
    ["docs/scripts/process-sponsors.js", "docs"],
    ["examples/get/server.js", "docs"],
    ["LICENSE", "docs"],
    ["package.json", "config"],
    ["tsconfig.build.json", "config"],
    ["vite.config.ts", "config"],
    ["gulpfile.js", "config"],
    [".github/workflows/ci.yml", "config"],
    [".gitignore", "config"],
    ["pyproject.toml", "config"],
    ["CITATION.cff", "config"],
  ])("%s -> %s", (path, kind) => {
    expect(classifyFile(path).kind).toBe(kind);
  });

  it("groups translations of one docs page and records the language", () => {
    expect(classifyFile("docs/pages/advanced/retry.md")).toEqual({ kind: "docs", docGroup: "docs/pages/advanced/retry.md", docLang: null });
    expect(classifyFile("docs/zh/pages/advanced/retry.md")).toEqual({ kind: "docs", docGroup: "docs/pages/advanced/retry.md", docLang: "zh" });
    expect(classifyFile("docs/fr/pages/advanced/retry.md").docGroup).toBe("docs/pages/advanced/retry.md");
    expect(classifyFile("docs/pt-BR/guide.md")).toMatchObject({ docGroup: "docs/guide.md", docLang: "pt-br" });
    expect(classifyFile("README.zh-CN.md")).toMatchObject({ docGroup: "README.md", docLang: "zh-cn" });
    expect(classifyFile("docs/README_ja.md")).toMatchObject({ docGroup: "docs/README.md", docLang: "ja" });
  });

  it("does not take ordinary names for language markers", () => {
    expect(classifyFile("docs/news/1.x.rst")).toMatchObject({ docGroup: "docs/news/1.x.rst", docLang: null });
    expect(classifyFile("docs/pages/advanced/api-reference.md").docLang).toBeNull();
    // A top-level es/ folder is ES modules, not Spanish; code files never get a group.
    expect(classifyFile("es/index.md").docLang).toBeNull();
    expect(classifyFile("src/es/index.ts")).toEqual({ kind: "source", docGroup: null, docLang: null });
  });
});

describe("query analysis", () => {
  it("detects Turkish by letters or common words, else English", () => {
    expect(detectQueryLang("İstek nasıl iptal ediliyor?")).toBe("tr");
    expect(detectQueryLang("Bu fonksiyon ne zaman cagriliyor")).toBe("tr");
    expect(detectQueryLang("How is a request cancelled?")).toBe("en");
  });

  it("tells user questions (docs) from implementation questions (code)", () => {
    expect(detectQueryIntent("How do I install Scrapy?")).toBe("docs");
    expect(detectQueryIntent("Which breaking changes do I need to handle when upgrading to v5?")).toBe("docs");
    expect(detectQueryIntent("How does the scheduler store pending requests?")).toBe("code");
    expect(detectQueryIntent("How is the download delay adjusted?")).toBe("code");
    // Turkish: first-person forms are docs, passive forms ask about the code.
    expect(detectQueryIntent("Scrapy'yi nasıl kurarım?")).toBe("docs");
    expect(detectQueryIntent("Bant genişliğini nasıl sınırlayabilirim?")).toBe("docs");
    expect(detectQueryIntent("İndirme gecikmesi nasıl ayarlanıyor?")).toBe("code");
    expect(detectQueryIntent("Hız son örneklerden nasıl hesaplanıyor?")).toBe("code");
  });

  it("keeps code-like tokens and splits them, drops stop words, strips Turkish suffixes after an apostrophe", () => {
    const t = queryTerms("How does the RegExpRouter use `NO_PROXY` and token'ları for the bodyLimit?");
    expect(t.words).toEqual(expect.arrayContaining(["regexprouter", "reg", "exp", "router", "no_proxy", "proxy", "token", "bodylimit", "body", "limit"]));
    expect(t.words).not.toContain("how");
    expect(t.words).not.toContain("the");
    expect(t.words).not.toContain("ları");
    expect(t.codeTokens).toEqual(expect.arrayContaining(["RegExpRouter", "NO_PROXY", "bodyLimit"]));
  });

  it("joins neighbouring words into candidate names (body limit -> bodylimit)", () => {
    expect(queryTerms("How does the body limit middleware reject requests?").names).toContain("bodylimit");
  });

  it("stems English plurals and tenses lightly and leaves short or Turkish words alone", () => {
    expect(["retries", "retried", "queues", "matches", "adjusted", "routes"].map(stem)).toEqual(["retry", "retry", "queue", "match", "adjust", "route"]);
    expect(stem("class")).toBe("class");
    expect(stem("yükleme")).toBe("yükleme");
  });

  it("never returns more than the maximum number of terms", () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}x`).join(" ");
    expect(queryTerms(long).words.length).toBe(MAX_TERMS);
  });
});

describe("buildTsQuery", () => {
  it("joins terms with OR and prefix-matches longer ones", () => {
    expect(buildTsQuery(["retry", "max", "io"])).toBe("retry:* | max | io");
  });

  it("strips every tsquery operator, so no syntax can be injected", () => {
    const q = buildTsQuery(["a&b", "!c", "x:*", "(d)", "<->", "'q'", "e|f", "\\"]);
    expect(q).not.toBeNull();
    expect(q).not.toMatch(/[&!()<>'\\]/);
    for (const part of q!.split(" | ")) expect(part).toMatch(/^[\p{L}\p{N}_]+(:\*)?$/u);
  });

  it("returns null when nothing is left", () => {
    expect(buildTsQuery(["&", "!", "a"])).toBeNull();
  });
});
