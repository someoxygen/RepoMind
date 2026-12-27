import { createHash } from "node:crypto";
import { groupByFolders } from "@/modules/architecture";
import { Chunker, ImportResolver, isCodeLanguage, readArchive } from "@/modules/indexing";
import { buildFixtureArchive } from "./lib/fixture-repo";
import { streamOf } from "./lib/tar";

/**
 * Prints a digest of everything the indexer derives from the fixture
 * (files, skip reasons, chunks with line ranges, import resolutions, modules).
 * Run on Windows and Linux: the digests must be identical.
 */
async function main(): Promise<void> {
  const archive = await buildFixtureArchive();
  const r = await readArchive(streamOf(archive, 4093), { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 });
  const byPath = new Map(r.files.map((f) => [f.path, f]));
  const resolver = new ImportResolver(byPath.keys(), (p) => byPath.get(p)?.content);
  const chunker = new Chunker();
  const parts = [];
  const edges: [string, string][] = [];
  for (const f of r.files) {
    const p = await chunker.parse(f.language, f.content);
    const imports = p.imports.map((i) => ({ ...i, r: resolver.resolve(f.path, i) }));
    for (const i of imports) if (i.r.kind === "local") for (const t of i.r.targets) edges.push([f.path, t]);
    parts.push({ path: f.path, lines: f.lineCount, chunks: p.chunks.map((c) => [c.symbolName, c.symbolKind, c.startLine, c.endLine, createHash("sha256").update(c.content).digest("hex")]), imports });
  }
  const modules = groupByFolders(r.files.filter((f) => isCodeLanguage(f.language)).map((f) => f.path), edges);
  const payload = JSON.stringify({ files: r.files.map((f) => [f.path, f.sizeBytes, createHash("sha256").update(f.content).digest("hex")]), skipped: r.skipped, parts, modules });
  const sum = (s: string) => createHash("sha256").update(s).digest("hex");
  console.log(JSON.stringify({
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
    archiveSha256: sum(Buffer.from(archive).toString("base64")),
    files: r.files.length,
    chunks: parts.reduce((n, p) => n + p.chunks.length, 0),
    modules: modules.length,
    digest: sum(payload),
  }));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
