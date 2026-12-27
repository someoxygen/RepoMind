import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { requeueAnalysis } from "@/modules/indexing";

/**
 * Re-runs only the analyzing stage of a ready snapshot; embeddings stay.
 * Usage: pnpm analysis:rerun <snapshotId>   (then run `pnpm worker`)
 */
async function main(): Promise<void> {
  const id = process.argv[2] ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("usage: pnpm analysis:rerun <snapshotId>");
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  try {
    const job = await requeueAnalysis(handle.db, id);
    console.log(job ? JSON.stringify({ snapshotId: id, jobId: job.jobId }) : "snapshot not found or not ready");
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
