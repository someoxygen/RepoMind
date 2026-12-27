import { env } from "@/infrastructure/config";
import { GitHubRepositorySource } from "@/infrastructure/github";
import { groupByFolders, isTestPath } from "@/modules/architecture";
import { Chunker, ImportResolver, isCodeLanguage, PermanentIndexError, readArchive } from "@/modules/indexing";
import { parseGitHubUrl } from "@/modules/repository";

/**
 * Dry run of download + parse + grouping for one public repository, without
 * the database and without embeddings. Prints limits, skip reasons, folder
 * structure, chunk counts, import resolution and candidate modules.
 * Usage: pnpm inspect:repo https://github.com/axios/axios
 */
async function main(): Promise<void> {
  const config = env();
  const ref = parseGitHubUrl(process.argv[2] ?? "");
  if (!ref) throw new Error("usage: pnpm inspect:repo <github url>");
  const { owner, name } = ref;
  const source = new GitHubRepositorySource(config.GITHUB_TOKEN);
  const limits = {
    maxArchiveBytes: config.INDEX_MAX_ARCHIVE_BYTES,
    maxUnpackedBytes: config.INDEX_MAX_UNPACKED_BYTES,
    maxFiles: config.INDEX_MAX_FILES,
    maxFileBytes: config.INDEX_MAX_FILE_BYTES,
    maxStoredTextBytes: config.INDEX_MAX_STORED_TEXT_BYTES,
  };

  const t0 = Date.now();
  const meta = await source.getMetadata(owner, name);
  let archive;
  try {
    archive = await readArchive(await source.fetchArchive(owner, name, meta.commitSha), limits);
  } catch (e) {
    if (e instanceof PermanentIndexError) {
      console.log(JSON.stringify({ repo: `${owner}/${name}`, license: meta.licenseSpdx, commit: meta.commitSha, fits: false, error: e.code }, null, 2));
      return;
    }
    throw e;
  }
  const tDownload = Date.now() - t0;

  const byPath = new Map(archive.files.map((f) => [f.path, f]));
  const resolver = new ImportResolver(byPath.keys(), (p) => byPath.get(p)?.content);
  const chunker = new Chunker();
  let chunks = 0;
  let maxChunkChars = 0;
  const imports = { total: 0, local: 0, unresolved: 0, external: 0 };
  const unresolved: string[] = [];
  const edges: [string, string][] = [];
  for (const f of archive.files) {
    const parsed = await chunker.parse(f.language, f.content);
    chunks += parsed.chunks.length;
    for (const c of parsed.chunks) maxChunkChars = Math.max(maxChunkChars, c.content.length);
    for (const i of parsed.imports) {
      imports.total++;
      const r = resolver.resolve(f.path, i);
      if (r.kind === "external") imports.external++;
      else {
        imports.local++;
        if (r.kind === "unresolved") {
          imports.unresolved++;
          if (unresolved.length < 15) unresolved.push(`${f.path}:${i.line} ${i.specifier}`);
        } else for (const t of r.targets) edges.push([f.path, t]);
      }
    }
  }
  const code = archive.files.filter((f) => isCodeLanguage(f.language));
  const modules = groupByFolders(code.map((f) => f.path), edges);
  const top = new Map<string, number>();
  for (const f of archive.files) {
    const t = f.path.includes("/") ? `${f.path.split("/")[0]}/` : "(root files)";
    top.set(t, (top.get(t) ?? 0) + 1);
  }
  const languages: Record<string, number> = {};
  for (const f of archive.files) languages[f.language] = (languages[f.language] ?? 0) + 1;
  const nonTestModules = modules.filter((m) => m.slug !== "tests");

  console.log(
    JSON.stringify(
      {
        repo: `${owner}/${name}`,
        license: meta.licenseSpdx,
        branch: meta.defaultBranch,
        commit: meta.commitSha,
        archiveMiB: +(archive.archiveBytes / 1048576).toFixed(2),
        unpackedMiB: +(archive.unpackedBytes / 1048576).toFixed(2),
        indexedFiles: archive.files.length,
        codeFiles: code.length,
        testFiles: code.filter((f) => isTestPath(f.path)).length,
        storedTextMiB: +(archive.files.reduce((n, f) => n + Buffer.byteLength(f.content), 0) / 1048576).toFixed(2),
        languages,
        skipped: archive.skipped,
        skippedExamples: archive.skippedExamples,
        topLevel: Object.fromEntries([...top.entries()].sort((a, b) => b[1] - a[1])),
        chunks,
        maxChunkChars,
        imports: { ...imports, unresolvedLocalRate: imports.local ? +(imports.unresolved / imports.local).toFixed(3) : 0 },
        unresolvedExamples: unresolved,
        modules: modules.map((m) => `${m.slug} (${m.files.length})`),
        moduleCountWithoutTests: nonTestModules.length,
        fits: {
          files: archive.files.length <= limits.maxFiles,
          modules5to15: nonTestModules.length >= 5 && nonTestModules.length <= 15,
        },
        ms: { download: tDownload, total: Date.now() - t0 },
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
