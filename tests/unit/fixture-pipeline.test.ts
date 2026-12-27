import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { groupByFolders } from "@/modules/architecture";
import { type ArchiveResult, Chunker, ImportResolver, readArchive, safeRelativePath, sliceLines, splitIdentifier } from "@/modules/indexing";
import { buildFixtureArchive } from "../../scripts/lib/fixture-repo";
import { streamOf } from "../../scripts/lib/tar";

const LIMITS = { maxArchiveBytes: 50 * 1024 * 1024, maxUnpackedBytes: 200 * 1024 * 1024, maxFiles: 1500, maxFileBytes: 300 * 1024, maxStoredTextBytes: 40 * 1024 * 1024 };

async function loadFixture(): Promise<ArchiveResult> {
  return readArchive(streamOf(await buildFixtureArchive(), 997), LIMITS);
}

async function analyse(result: ArchiveResult) {
  const chunker = new Chunker();
  const byPath = new Map(result.files.map((f) => [f.path, f]));
  const resolver = new ImportResolver(byPath.keys(), (p) => byPath.get(p)?.content);
  const out = [];
  for (const f of result.files) {
    const parsed = await chunker.parse(f.language, f.content);
    out.push({ path: f.path, chunks: parsed.chunks, imports: parsed.imports.map((i) => ({ ...i, resolution: resolver.resolve(f.path, i) })) });
  }
  return out;
}

describe("fixture repository", () => {
  it("indexes the right files and reports every skip reason", async () => {
    const r = await loadFixture();
    const paths = r.files.map((f) => f.path);
    expect(paths).toContain("src/index.ts");
    expect(paths).toContain("tools/py/pkg/core.py");
    for (const skipped of ["node_modules/zod/index.js", "dist/bundle.js", "pnpm-lock.yaml", ".env", "src/generated/api.ts", "public/app.min.js", "src/empty.ts", "src/link.ts", "big/huge.ts", "assets/logo.png", "src/latin1.txt"]) {
      expect(paths, skipped).not.toContain(skipped);
    }
    expect(r.skipped).toMatchObject({ dependency_dir: 1, build_output: 1, lock_file: 1, secret: 1, generated: 1, minified: 1, empty: 1, symlink: 1, too_large: 1, non_utf8: 1 });
    expect((r.skipped.asset ?? 0) + (r.skipped.binary ?? 0)).toBe(1);
  });

  it("keeps NFC/NFD and case-different names as distinct files, in code-unit order", async () => {
    const paths = (await loadFixture()).files.map((f) => f.path);
    expect(paths).toContain("src/utils/caf\u00e9.ts");
    expect(paths).toContain("src/utils/cafe\u0301.ts");
    expect(paths).toContain("src/utils/strings.ts");
    expect(paths).toContain("src/utils/Strings.ts");
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it("normalizes CRLF and keeps lone CR, so line numbers match the source", async () => {
    const r = await loadFixture();
    const env = r.files.find((f) => f.path === "src/core/env.ts")!;
    expect(env.content).toBe('export function readEnv() {\n  return process.env.NODE_ENV ?? "dev";\n}\n');
    expect(env.lineCount).toBe(3);
    const mac = r.files.find((f) => f.path === "src/legacy/mac.js")!;
    expect(mac.content.includes("\r")).toBe(true);
  });

  it("every chunk's content is exactly its line range of the file", async () => {
    const r = await loadFixture();
    const byPath = new Map(r.files.map((f) => [f.path, f.content]));
    for (const file of await analyse(r)) {
      for (const c of file.chunks) {
        expect(c.startLine).toBeGreaterThanOrEqual(1);
        expect(c.endLine).toBeGreaterThanOrEqual(c.startLine);
        expect(c.content).toBe(sliceLines(byPath.get(file.path)!, c.startLine, c.endLine));
      }
    }
  });

  it("chunks by symbol, includes doc comments and splits long symbols with overlap", async () => {
    const files = await analyse(await loadFixture());
    const http = files.find((f) => f.path === "src/server/http.ts")!;
    const create = http.chunks.find((c) => c.symbolName === "createServer")!;
    expect(create.content.startsWith("/** Creates the HTTP server. */")).toBe(true);
    expect(http.chunks.find((c) => c.symbolName === "Server")?.symbolKind).toBe("class");
    const long = files.find((f) => f.path === "src/core/long.ts")!.chunks.filter((c) => c.symbolName === "longCalculation");
    expect(long.length).toBeGreaterThan(3);
    for (let i = 1; i < long.length; i++) expect(long[i]!.startLine).toBe(long[i - 1]!.endLine - 9);
    const py = files.find((f) => f.path === "tools/py/pkg/core.py")!;
    expect(py.chunks.map((c) => c.symbolName)).toEqual(expect.arrayContaining(["Runner", "run"]));
  });

  it("resolves relative, alias, baseUrl, index, .js->.ts and Python imports; flags unresolved ones", async () => {
    const files = await analyse(await loadFixture());
    const res = (path: string) => Object.fromEntries(files.find((f) => f.path === path)!.imports.map((i) => [i.specifier, i.resolution]));
    expect(res("src/index.ts")).toMatchObject({
      "./server/http": { kind: "local", targets: ["src/server/http.ts"] },
      "@core/config": { kind: "local", targets: ["src/core/config.ts"] },
      "@utils": { kind: "local", targets: ["src/utils/index.ts"] },
      "./types": { kind: "local", targets: ["src/types.ts"] },
      zod: { kind: "external", packageName: "zod" },
      "./does-not-exist": { kind: "unresolved" },
    });
    expect(res("src/server/http.ts")).toMatchObject({ "../router": { targets: ["src/router/index.ts"] }, "../core/logger.js": { targets: ["src/core/logger.ts"] } });
    // Case-sensitive: "./Strings" and "./strings" are different files.
    expect(res("src/utils/index.ts")).toMatchObject({ "./strings": { targets: ["src/utils/strings.ts"] }, "./Strings": { targets: ["src/utils/Strings.ts"] } });
    expect(res("src/legacy/old.js")).toMatchObject({ path: { kind: "external" }, "../core/config": { targets: ["src/core/config.ts"] }, "./lazy.js": { targets: ["src/legacy/lazy.js"] } });
    const py = files.find((f) => f.path === "tools/py/pkg/core.py")!.imports;
    const find = (spec: string) => py.find((i) => i.specifier === spec)!.resolution;
    expect(find(".")).toMatchObject({ kind: "local", targets: ["tools/py/pkg/helpers.py"] });
    expect(find(".helpers")).toMatchObject({ kind: "local", targets: ["tools/py/pkg/helpers.py"] });
    expect(find("..missing_parent")).toMatchObject({ kind: "unresolved" });
    expect(find("pkg.helpers")).toMatchObject({ kind: "local", targets: ["tools/py/pkg/helpers.py"] });
    expect(find("os")).toMatchObject({ kind: "external" });
    expect(find("requests")).toMatchObject({ kind: "external" });
  });

  it("groups modules deterministically by folder with tests separate", async () => {
    const r = await loadFixture();
    const code = r.files.filter((f) => /\.(ts|tsx|js|py)$/.test(f.path)).map((f) => f.path);
    const a = groupByFolders(code, []);
    const b = groupByFolders([...code].reverse(), []);
    expect(a).toEqual(b);
    expect(a.find((m) => m.slug === "tests")?.files).toEqual(["tests/index.test.ts"]);
    expect(new Set(a.map((m) => m.slug)).size).toBe(a.length);
  });

  it("produces byte-identical results regardless of stream chunking (OS-independent)", async () => {
    const digest = async (chunk: number) => {
      const r = await readArchive(streamOf(await buildFixtureArchive(), chunk), LIMITS);
      return createHash("sha256").update(JSON.stringify({ files: r.files, skipped: r.skipped, analysis: await analyse(r) })).digest("hex");
    };
    const first = await digest(1);
    expect(await digest(65_536)).toBe(first);
    expect(await digest(4_093)).toBe(first);
  });
});

describe("build/ folder rule", () => {
  it("keeps hand-written TypeScript build scripts but skips compiled output", async () => {
    const { classifyPath } = await import("@/modules/indexing");
    // honojs/hono: adapters/*/vite.config.ts import ../../build/dts-plugins
    expect(classifyPath("build/dts-plugins.ts")).toBeNull();
    expect(classifyPath("build/fixtures/declaration-emit/index.ts")).toBeNull();
    expect(classifyPath("packages/x/build/config.mts")).toBeNull();
    expect(classifyPath("build/index.js")).toBe("build_output");
    expect(classifyPath("build/types/index.d.ts")).toBe("build_output");
    expect(classifyPath("build/lib/scrapy/__init__.py")).toBe("build_output");
    expect(classifyPath("dist/build/x.ts")).toBe("build_output");
    expect(classifyPath("build/node_modules/x/index.ts")).toBe("dependency_dir");
  });
});

describe("helpers", () => {
  it("UI skip-reason keys match the indexer's", async () => {
    const { SKIP_REASONS } = await import("@/modules/indexing");
    const { SKIP_REASON_KEYS } = await import("@/contracts/snapshots");
    expect([...SKIP_REASON_KEYS].sort()).toEqual([...SKIP_REASONS].sort());
    const { CHUNK_SKIP_REASON_KEYS } = await import("@/contracts/snapshots");
    const { CHUNK_SKIP_REASONS } = await import("@/modules/indexing");
    expect([...CHUNK_SKIP_REASON_KEYS].sort()).toEqual([...CHUNK_SKIP_REASONS].sort());
  });
  it("UI error codes cover every permanent indexing error", async () => {
    const { PERMANENT_ERROR_CODES } = await import("@/modules/indexing");
    const { INDEX_ERROR_CODES } = await import("@/contracts/snapshots");
    for (const c of PERMANENT_ERROR_CODES) expect(INDEX_ERROR_CODES).toContain(c);
  });
  it("splitIdentifier handles camelCase, acronyms and snake_case", () => {
    expect(splitIdentifier("parseHTTPResponse_v2")).toEqual(["parse", "http", "response", "v2"]);
    expect(splitIdentifier("get_user_name")).toEqual(["get", "user", "name"]);
  });
  it("safeRelativePath rejects NUL directly", () => {
    expect(safeRelativePath("a\u0000b.ts")).toBeNull();
    expect(safeRelativePath("C:/x.ts")).toBeNull();
    expect(safeRelativePath("ok/x.ts")).toBe("ok/x.ts");
    expect(safeRelativePath("src/evil\u202egnp.ts")).toBeNull();
    expect(safeRelativePath("src/caf\u00e9.ts")).toBe("src/caf\u00e9.ts");
  });
});
