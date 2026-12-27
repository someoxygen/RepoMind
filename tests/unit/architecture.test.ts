import { describe, expect, it } from "vitest";
import {
  type FactFile,
  applyMoves,
  backtickedPaths,
  isTypeOnlyImport,
  moduleGraph,
  parseToml,
  pythonTypeCheckingLines,
  repoFacts,
  resolveEntry,
  stronglyConnected,
  validateAnalysis,
} from "@/modules/architecture";

const file = (path: string, content: string | null = null, language: string | null = "typescript", lineCount = 10): FactFile => ({ path, content, language, lineCount, code: language !== null });

describe("repoFacts: package.json", () => {
  const pkg = JSON.stringify(
    {
      name: "demo",
      main: "./dist/index.js",
      types: "./dist/index.d.ts",
      typings: "./dist/index.d.ts",
      bin: { demo: "./bin/cli.js" },
      exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./utils": "./dist/utils/index.js", "./package.json": "./package.json" },
      engines: { node: ">=20" },
      dependencies: { zod: "^4.0.0" },
      peerDependencies: { react: "^19" },
      devDependencies: { vitest: "^4", typescript: "^6", "left-pad": "1" },
    },
    null,
    2,
  );
  const files = [file("package.json", pkg, null), file("src/index.ts"), file("src/utils/index.ts"), file("bin/cli.js", null, "javascript"), file("README.md", null, null)];
  const facts = repoFacts(files);

  it("reads runtime, dependencies, peers and known dev tools with their lines", () => {
    const names = facts.technologies.map((t) => `${t.category}:${t.name}`);
    expect(names).toEqual(["runtime:Node.js", "library:zod", "framework:react", "test:Vitest", "language:TypeScript"]);
    const zod = facts.technologies.find((t) => t.name === "zod")!;
    expect(pkg.split("\n")[zod.source.line! - 1]).toContain('"zod"');
    expect(facts.otherDevDependencies).toBe(1);
  });

  it("maps built entry points to existing sources and marks them inferred", () => {
    const byLabel = Object.fromEntries(facts.entryPoints.map((e) => [e.label, e]));
    expect(byLabel.main).toMatchObject({ path: "src/index.ts", inferred: true });
    expect(byLabel["bin demo"]).toMatchObject({ path: "bin/cli.js", inferred: false });
    expect(byLabel["exports ./utils"]).toMatchObject({ path: "src/utils/index.ts", inferred: true });
    expect(facts.entryPoints.some((e) => e.label.includes("package.json"))).toBe(false);
    // types and typings name the same file: one entry
    expect(facts.entryPoints.filter((e) => e.kind === "types")).toHaveLength(1);
    for (const e of facts.entryPoints) expect(e.path === null || files.some((f) => f.path === e.path)).toBe(true);
  });

  it("never invents a path that is not in the snapshot", () => {
    expect(resolveEntry("./dist/missing.js", new Set(["src/index.ts"]))).toEqual({ path: null, inferred: false });
    expect(resolveEntry("./dist/node/axios.cjs", new Set(["lib/axios.js"]))).toEqual({ path: "lib/axios.js", inferred: true });
  });

  it("ignores nested manifests and broken JSON", () => {
    expect(repoFacts([file("docs/package.json", pkg, null)]).technologies).toEqual([]);
    expect(repoFacts([file("package.json", "{ not json", null)]).technologies).toEqual([]);
  });
});

describe("repoFacts: Python", () => {
  const toml = [
    "[build-system]",
    'requires = ["hatchling"]',
    'build-backend = "hatchling.build"',
    "",
    "[project]",
    'name = "demo" # comment',
    "dependencies = [",
    '    "Twisted>=23.10.0",',
    "    'backports.zstd>=1.3.0; python_version < \"3.14\"',",
    '    "lxml",',
    "]",
    'requires-python = ">=3.11"',
    "",
    "[project.scripts]",
    'demo = "demo.cmdline:execute"',
    "",
    "[tool.pytest.ini_options]",
    'addopts = "-q"',
  ].join("\n");
  const files = [file("pyproject.toml", toml, null), file("demo/__init__.py", null, "python"), file("demo/cmdline.py", null, "python"), file("demo/__main__.py", null, "python")];
  const facts = repoFacts(files);

  it("parses the TOML subset", () => {
    const t = parseToml(toml);
    expect(t.get("project")!.get("name")!.value).toBe("demo");
    expect(t.get("project")!.get("dependencies")!.value).toEqual(["Twisted>=23.10.0", 'backports.zstd>=1.3.0; python_version < "3.14"', "lxml"]);
    expect(t.get("project.scripts")!.get("demo")).toEqual({ value: "demo.cmdline:execute", line: 15 });
  });

  it("reads Python version, dependencies (env markers removed), backend and tools", () => {
    const names = facts.technologies.map((t) => `${t.category}:${t.name}:${t.version ?? ""}`);
    expect(names).toEqual(["language:Python:>=3.11", "library:Twisted:>=23.10.0", "library:backports.zstd:>=1.3.0", "library:lxml:", "build:Hatchling:", "test:pytest:"]);
    expect(facts.technologies.find((t) => t.name === "lxml")!.source.line).toBe(10);
    expect(facts.technologies.find((t) => t.name === "pytest")!.source.line).toBe(17);
  });

  it("finds console scripts and python -m entry points", () => {
    expect(facts.entryPoints.map((e) => `${e.label}->${e.path}`)).toEqual(["demo (console script)->demo/cmdline.py", "python -m demo->demo/__main__.py"]);
  });

  it("reads requirements files and setup.cfg console scripts", () => {
    const cfg = "[metadata]\nname = x\n\n[options.entry_points]\nconsole_scripts =\n    demo = demo.cmdline:execute\n";
    const f = repoFacts([file("requirements.txt", "# pinned\nrequests==2.0  # http\n-e .\n", null), file("setup.cfg", cfg, null), file("demo/cmdline.py", null, "python")]);
    expect(f.technologies.map((t) => `${t.name}:${t.version}:${t.source.line}`)).toEqual(["requests:==2.0:2"]);
    expect(f.entryPoints.map((e) => `${e.label}->${e.path}@${e.source.line}`)).toEqual(["demo (console script)->demo/cmdline.py@6"]);
  });
});

describe("language split", () => {
  it("counts code lines per language and skips non-code files", () => {
    const f = repoFacts([file("a.ts", null, "typescript", 75), file("b.py", null, "python", 25), { ...file("t.test.ts", null, "typescript", 1000), code: false }]);
    expect(f.languages).toEqual([
      { language: "typescript", files: 1, lines: 75, share: 75 },
      { language: "python", files: 1, lines: 25, share: 25 },
    ]);
  });
});

describe("moduleGraph", () => {
  const moduleOf = new Map([
    ["a/1.ts", "a"],
    ["a/2.ts", "a"],
    ["b/1.ts", "b"],
    ["c/1.ts", "c"],
  ]);
  const g = moduleGraph(
    [
      { source: "a/1.ts", target: "b/1.ts", typeOnly: false },
      { source: "a/2.ts", target: "b/1.ts", typeOnly: true },
      { source: "b/1.ts", target: "a/1.ts", typeOnly: false },
      { source: "b/1.ts", target: "c/1.ts", typeOnly: true },
      { source: "c/1.ts", target: "a/1.ts", typeOnly: false },
      { source: "a/1.ts", target: "a/2.ts", typeOnly: false },
      { source: "a/1.ts", target: "package.json", typeOnly: false },
    ],
    moduleOf,
  );

  it("sums file imports per module pair and splits runtime from type-only", () => {
    expect(g.edges.map((e) => `${e.from}>${e.to}:${e.count}/${e.runtime}/${e.typeOnly}`)).toEqual(["a>b:2/1/1", "b>a:1/1/0", "b>c:1/0/1", "c>a:1/1/0"]);
    expect(g.internalImports).toBe(1);
    expect(g.unassignedImports).toBe(1);
  });

  it("finds cycles over runtime imports only", () => {
    // b -> c is type-only, so c is not in the a <-> b cycle
    expect(g.cycles).toEqual([["a", "b"]]);
    expect(g.edges.filter((e) => e.inCycle).map((e) => `${e.from}>${e.to}`)).toEqual(["a>b", "b>a"]);
    expect(g.edges.filter((e) => e.mutual).map((e) => `${e.from}>${e.to}`)).toEqual(["a>b", "b>a"]);
  });

  it("Tarjan handles long chains without recursion", () => {
    const n = 5_000;
    const nodes = Array.from({ length: n }, (_, i) => `m${String(i).padStart(5, "0")}`);
    const edges = nodes.slice(1).map((m, i) => [nodes[i]!, m] as [string, string]);
    edges.push([nodes[n - 1]!, nodes[0]!]);
    const scc = stronglyConnected(nodes, edges);
    expect(scc).toHaveLength(1);
    expect(scc[0]).toHaveLength(n);
  });
});

describe("type-only imports", () => {
  it("TypeScript: import type and export type are type-only; inline type specifiers are not", () => {
    expect(isTypeOnlyImport("type", undefined, undefined, 1)).toBe(true);
    expect(isTypeOnlyImport("reexport", "export type { A } from './a'", undefined, 1)).toBe(true);
    expect(isTypeOnlyImport("reexport", "export { type A, b } from './a'", undefined, 1)).toBe(false);
    expect(isTypeOnlyImport("import", "import { type A } from './a'", undefined, 1)).toBe(false);
  });

  it("Python: imports under if TYPE_CHECKING are type-only, else-branches are not", () => {
    const src = [
      "from __future__ import annotations",
      "from typing import TYPE_CHECKING",
      "import os",
      "if TYPE_CHECKING:",
      "    # comment",
      "    from scrapy.http import Response",
      "",
      "    from scrapy import Spider",
      "else:",
      "    from scrapy import Item",
      "def f():",
      "    if typing.TYPE_CHECKING:",
      "        import json",
      "    return 1",
    ].join("\n");
    const lines = pythonTypeCheckingLines(src);
    expect([...lines]).toEqual([6, 8, 13]);
    expect(isTypeOnlyImport("python", undefined, lines, 6)).toBe(true);
    expect(isTypeOnlyImport("python", undefined, lines, 10)).toBe(false);
    expect(isTypeOnlyImport("python", undefined, lines, 3)).toBe(false);
  });
});

describe("validateAnalysis", () => {
  const ctx = {
    paths: new Set(["README.md", "src/index.ts", "src/core/app.ts", "src/utils/url.ts", "test/app.test.ts"]),
    modules: [
      { slug: "src-core", kind: "code" as const, files: ["src/core/app.ts", "src/index.ts"] },
      { slug: "src-utils", kind: "code" as const, files: ["src/utils/url.ts"] },
      { slug: "tests", kind: "tests" as const, files: ["test/app.test.ts"] },
    ],
    packageNames: new Set(["demo", "zod"]),
  };
  const t = (s: string) => ({ tr: `${s} (tr)`, en: s });
  const good = {
    purpose: { ...t("A tiny web framework; `src/index.ts` exports `createApp`."), sources: ["README.md", "src/index.ts"] },
    highlights: [
      { ...t("The app lives in `src/core/app.ts`."), sources: ["src/core/app.ts"] },
      { ...t("URL helpers are in `src/utils/`; schemas use `zod/v4`."), sources: ["src/utils/url.ts"] },
    ],
    readingOrder: ["README.md", "src/index.ts", "src/core/app.ts", "src/utils/url.ts"].map((path) => ({ path, reason: t("start here") })),
    modules: [
      { slug: "src-core", name: t("Core app"), description: t("Creates the app.") },
      { slug: "src-utils", name: t("URL helpers"), description: t("Parses URLs.") },
      { slug: "tests", name: t("Tests"), description: t("Unit tests.") },
    ],
    moves: [],
  };

  it("accepts output whose paths all exist", () => {
    const r = validateAnalysis(JSON.stringify(good), ctx);
    expect(r.errors).toEqual([]);
    expect(r.value!.names.get("src-core")!.name.en).toBe("Core app");
    expect(r.value!.readingOrder).toHaveLength(4);
  });

  it("reports invented paths, URLs, HTML, unknown and missing modules", () => {
    const bad = structuredClone(good) as typeof good;
    bad.purpose.en = "See `src/server/main.ts` and https://evil.example";
    bad.highlights[0]!.sources = ["src/nope.ts"];
    bad.readingOrder[1]!.path = "lib/invented.js";
    bad.modules[1] = { slug: "made-up", name: t("<b>Bold</b>"), description: t("x") };
    const r = validateAnalysis(JSON.stringify(bad), ctx);
    expect(r.errors.join("\n")).toMatch(/`src\/server\/main\.ts`, which is not a file/);
    expect(r.errors.join("\n")).toMatch(/purpose\.en contains a link/);
    expect(r.errors.join("\n")).toMatch(/highlights\[0\]\.sources: `src\/nope\.ts`/);
    expect(r.errors.join("\n")).toMatch(/readingOrder\[1\]\.path: `lib\/invented\.js`/);
    expect(r.errors.join("\n")).toMatch(/"made-up" is not one of the given modules/);
    expect(r.errors.join("\n")).toMatch(/"src-utils" is missing/);
    // An invalid purpose makes the whole result unusable (folder names, or the previous analysis, stay).
    expect(r.value).toBeNull();

    // Other bad items are removed and reported; the rest is kept.
    const partly = structuredClone(good) as typeof good;
    partly.readingOrder[1]!.path = "lib/invented.js";
    partly.modules[1] = { slug: "made-up", name: t("<b>Bold</b>"), description: t("x") };
    const p = validateAnalysis(JSON.stringify(partly), ctx);
    expect(p.value!.readingOrder.map((x) => x.path)).not.toContain("lib/invented.js");
    expect(p.value!.names.has("made-up")).toBe(false);
    expect(p.value!.names.has("src-core")).toBe(true);
    expect(p.dropped.join("\n")).toContain("lib/invented.js");
  });

  it("never echoes model text other than plain path or slug tokens in error messages", () => {
    const bad = structuredClone(good) as typeof good;
    bad.highlights[0]!.sources = ["<script>alert(1)</script>"];
    bad.modules[0] = { slug: "x\" onerror=1", name: t("a"), description: t("b") };
    const r = validateAnalysis(JSON.stringify(bad), ctx);
    expect(r.errors.join("\n")).toContain("(invalid value)");
    expect(r.errors.join("\n")).not.toMatch(/<script|onerror/);
  });

  it("rejects non-JSON and schema violations", () => {
    expect(validateAnalysis("not json", ctx).errors).toEqual(["the output is not valid JSON"]);
    expect(validateAnalysis(JSON.stringify({ ...good, moves: Array(9).fill({ file: "a", to: "b", reason: "c" }) }), ctx).value).toBeNull();
    expect(validateAnalysis("```json\n" + JSON.stringify(good) + "\n```", ctx).errors).toEqual([]);
  });

  it("backticked tokens count as paths only with a slash or a file extension", () => {
    expect(backtickedPaths("Use `createApp()`, `src/core/`, `index.ts`, `app.get`, `a/b.ts`.")).toEqual(["src/core/", "index.ts", "a/b.ts"]);
  });
});

describe("applyMoves", () => {
  const drafts = () => [
    { slug: "a", name: { tr: "a", en: "a" }, pathPatterns: ["a/**"], files: ["a/1.ts", "a/2.ts"], kind: "code" as const },
    { slug: "b", name: { tr: "b", en: "b" }, pathPatterns: ["b/**"], files: ["b/1.ts"], kind: "code" as const },
    { slug: "tests", name: { tr: "t", en: "t" }, pathPatterns: ["(test files)"], files: ["a/1.test.ts"], kind: "tests" as const },
  ];

  it("moves files and keeps every file in exactly one module", () => {
    const d = drafts();
    const r = applyMoves(d, [{ file: "a/2.ts", to: "b", reason: "belongs to b" }]);
    expect(r.applied).toEqual([{ file: "a/2.ts", from: "a", to: "b", reason: "belongs to b" }]);
    const all = d.flatMap((m) => m.files);
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(["a/1.test.ts", "a/1.ts", "a/2.ts", "b/1.ts"]);
  });

  it("rejects moves touching tests, unknown targets, unknown files and moves that empty a module", () => {
    const d = drafts();
    const r = applyMoves(d, [
      { file: "a/1.test.ts", to: "a", reason: "" },
      { file: "a/1.ts", to: "tests", reason: "" },
      { file: "a/1.ts", to: "zzz", reason: "" },
      { file: "nope.ts", to: "a", reason: "" },
      { file: "b/1.ts", to: "a", reason: "" },
    ]);
    expect(r.applied).toEqual([]);
    expect(r.rejected).toHaveLength(5);
    expect(d.map((m) => m.files.length)).toEqual([2, 1, 1]);
  });
});

describe("license", () => {
  it("prefers the manifest, then recognises the LICENSE text", async () => {
    const { detectLicense } = await import("@/modules/architecture/facts");
    expect(detectLicense([file("package.json", '{\n  "name": "x",\n  "license": "MIT"\n}', null)])).toEqual({ spdx: "MIT", source: { path: "package.json", line: 3 } });
    expect(detectLicense([file("pyproject.toml", '[project]\nname = "x"\nlicense = "BSD-3-Clause"\n', null)])).toEqual({ spdx: "BSD-3-Clause", source: { path: "pyproject.toml", line: 3 } });
    const bsd = "Copyright (c) X.\nRedistribution and use in source and binary forms, with or without modification...\n3. Neither the name of X nor ...";
    expect(detectLicense([file("LICENSE", bsd, null)])!.spdx).toBe("BSD-3-Clause");
    expect(detectLicense([file("LICENSE.md", "Permission is hereby granted, free of charge, to any person", null)])!.spdx).toBe("MIT");
    expect(detectLicense([file("LICENSE", "All rights reserved.", null)])).toBeNull();
    expect(detectLicense([file("package.json", '{"license":"UNLICENSED"}', null)])).toBeNull();
  });
});
