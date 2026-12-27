import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { FILE_CLASS_VERSION, classifySnapshotFiles } from "@/modules/indexing";

/**
 * Updates files.kind / doc_group / doc_lang of existing snapshots to the
 * current FILE_CLASS_VERSION (Stage 3A). Path-only, in place: chunks and
 * embeddings are not touched, nothing is re-embedded.
 * Usage: pnpm search:classify [snapshotId] [--force]
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const snapshotId = args.find((a) => /^[0-9a-f-]{36}$/i.test(a));
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  try {
    const result = await classifySnapshotFiles(handle.db, { snapshotId, force: args.includes("--force") });
    console.log(JSON.stringify({ version: FILE_CLASS_VERSION, snapshots: result }, null, 2));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
