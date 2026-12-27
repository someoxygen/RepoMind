import { env } from "@/infrastructure/config";
import { INDEX_STAGES, type IndexStage, createDb } from "@/infrastructure/db";
import { requeueJob } from "@/modules/indexing";

/**
 * Operator retry of a failed or waiting job: attempts start over and the job
 * resumes after its last completed stage (or from --from <stage>). Deletes
 * nothing; existing embeddings are reused.
 * Usage: pnpm job:retry <snapshotId> [--from downloading|parsing|embedding|analyzing]   (then run `pnpm worker`)
 */
async function main(): Promise<void> {
  const [id = "", flag, stage] = process.argv.slice(2);
  if (!/^[0-9a-f-]{36}$/i.test(id) || (flag !== undefined && flag !== "--from")) throw new Error("usage: pnpm job:retry <snapshotId> [--from <stage>]");
  if (flag && !(INDEX_STAGES as readonly string[]).includes(stage ?? "")) throw new Error(`--from must be one of ${INDEX_STAGES.join(", ")}`);
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  try {
    console.log(JSON.stringify({ snapshotId: id, ...(await requeueJob(handle.db, id, stage as IndexStage | undefined)) }));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
