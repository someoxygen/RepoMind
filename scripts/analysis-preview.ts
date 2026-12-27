import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { ANALYZE_PROMPT_VERSION, analyzeSystem, analyzeUserMessage } from "@/modules/architecture";
import { prepareAnalysis } from "@/modules/indexing";

/**
 * Dry run of the Stage 4 analysis: prints the deterministic facts, modules,
 * module edges and the prompt size. No LLM call, no writes.
 * Usage: pnpm analysis:preview <snapshotId> [--prompt]
 */
async function main(): Promise<void> {
  const id = process.argv[2] ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("usage: pnpm analysis:preview <snapshotId> [--prompt]");
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  try {
    const prep = await prepareAnalysis(handle.db, id);
    if (!prep) throw new Error("snapshot not found");
    const system = analyzeSystem(prep.promptInput);
    const user = analyzeUserMessage(prep.promptInput);
    if (process.argv.includes("--prompt")) {
      console.log(system, "\n\n", user);
      return;
    }
    console.log(
      JSON.stringify(
        {
          repo: `${prep.snap.owner}/${prep.snap.name}`,
          prompt: ANALYZE_PROMPT_VERSION,
          promptChars: system.length + user.length,
          promptTokensApprox: Math.round((system.length + user.length) / 3.5),
          facts: prep.facts,
          modules: prep.drafts.map((d) => ({ slug: d.slug, kind: d.kind, files: d.files.length, patterns: d.pathPatterns })),
          edges: prep.graph.edges.length,
          cycles: prep.graph.cycles,
          typeOnlyImports: [...prep.typeOnly.values()].filter(Boolean).length,
          imports: prep.depRows.length,
        },
        null,
        2,
      ),
    );
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
