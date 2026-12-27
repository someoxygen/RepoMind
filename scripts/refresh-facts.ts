import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { refreshFacts } from "@/modules/indexing";

/**
 * Recomputes the deterministic repo facts of an analysed snapshot (no LLM,
 * no embeddings; modules and the summary stay).
 * Usage: pnpm analysis:facts <snapshotId>
 */
async function main(): Promise<void> {
  const id = process.argv[2] ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("usage: pnpm analysis:facts <snapshotId>");
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  try {
    const facts = await refreshFacts(handle.db, id);
    console.log(facts ? JSON.stringify({ snapshotId: id, technologies: facts.technologies.length, entryPoints: facts.entryPointsTotal, license: facts.license?.spdx ?? null }) : "snapshot not found");
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
