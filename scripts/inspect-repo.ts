import { env } from "@/infrastructure/config";
import { GitHubRepositorySource } from "@/infrastructure/github";
import { groupByFolders, isTestPath } from "@/modules/architecture";
import { CLOUDFLARE_BATCH_TOKEN_BUDGET, estimateNeurons, estimateTokens } from "@/infrastructure/embeddings";
import { Chunker, ImportResolver, embeddingInput, fitEmbeddingInput, packBatch, paddedTokens, isCodeLanguage, PermanentIndexError, readArchive } from "@/modules/indexing";
import { parseGitHubUrl } from "@/modules/repository";

/**
 * Dry run of download + parse + grouping for one public repository, without
 * the database and without embeddings. Prints limits, skip reasons, folder
 * structure, chunk counts, import resolution, candidate modules and the embedding cost of a fresh index (unique inputs,
 * estimated tokens and Neurons, computed per batch the way the worker reserves them).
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
  const inputs = new Map<string, string>(); // dedupe like the worker (by input text)
  const fit = { chunks: 0, split: 0, skippedLines: [] as string[] };
  const edges: [string, string][] = [];
  for (const f of archive.files) {
    const parsed = await chunker.parse(f.language, f.content);
    chunks += parsed.chunks.length;
    for (const c of parsed.chunks) maxChunkChars = Math.max(maxChunkChars, c.content.length);
    for (const draft of parsed.chunks) {
      const r = fitEmbeddingInput(f.path, draft);
      if (r.split) fit.split++;
      for (const sk of r.skipped) fit.skippedLines.push(`${f.path}:${sk.startLine}`);
      fit.chunks += r.chunks.length;
      for (const c of r.chunks) {
        const text = embeddingInput(f.path, c.parentSymbol, c.symbolName, c.content);
        inputs.set(text, text);
      }
    }
    for (const i of parsed.imports) {
      imports.total++;
      const r = resolver.resolve(f.path, i);
      if (r.kind === "external") imports.external++;
      else {
        imports.local++;
        if (r.kind === "unresolved") {
          imports.unresolved++;
          if (unresolved.length < 50) unresolved.push(`${f.path}:${i.line} ${i.specifier}`);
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
  // Same request plan as the worker: shortest first, packed to the padded budget.
  // Neurons are reserved per request on padded tokens (upper bound); unpadded = real-token estimate.
  const unique = [...inputs.values()].sort((a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || (a < b ? -1 : 1));
  let neurons = 0;
  let neuronsUnpadded = 0;
  let padded = 0;
  let apiCalls = 0;
  for (let i = 0; i < unique.length; ) {
    const group = packBatch(unique.slice(i, i + config.EMBEDDING_BATCH_SIZE).map((text) => ({ text })), config.EMBEDDING_BATCH_SIZE, CLOUDFLARE_BATCH_TOKEN_BUDGET).map((g) => g.text);
    padded += paddedTokens(group);
    neurons += estimateNeurons(paddedTokens(group));
    neuronsUnpadded += estimateNeurons(estimateTokens(group));
    apiCalls++;
    i += group.length;
  }
  const tokens = estimateTokens(unique);
  const chars = unique.reduce((n, t) => n + t.length, 0);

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
        embedding: {
          chunksAfterFit: fit.chunks,
          splitChunks: fit.split,
          skippedLines: fit.skippedLines.length,
          skippedLineExamples: fit.skippedLines.slice(0, 5),
          uniqueInputs: unique.length,
          inputChars: chars,
          estimatedTokens: tokens,
          paddedTokens: padded,
          apiCalls,
          estimatedNeurons: neurons,
          estimatedNeuronsUnpadded: neuronsUnpadded,
        },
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
