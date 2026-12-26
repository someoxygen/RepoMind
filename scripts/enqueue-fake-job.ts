import { env, resolveProviders } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { enqueueSnapshot, indexVersion } from "@/modules/indexing";

/**
 * Stage 1 smoke test: enqueues a clearly-labelled fake job.
 * Usage: pnpm job:fake  (then run `pnpm worker` and open the printed URL)
 */
async function main(): Promise<void> {
  const config = env();
  if (config.APP_PROFILE !== "fake") throw new Error("job:fake only runs with APP_PROFILE=fake");
  const providers = resolveProviders(config);
  const handle = createDb(config.DATABASE_URL, { max: 1 });
  try {
    const { snapshotId, jobId } = await enqueueSnapshot(handle.db, {
      owner: "repomind-fixture",
      name: "fake-job",
      description: "Placeholder repository for the Stage 1 fake job",
      commitSha: `fake-${Date.now().toString(16)}`,
      indexVersion: indexVersion(providers.embeddings),
      stats: { fake: true },
    });
    const base = config.PUBLIC_BASE_URL ?? "http://localhost:3000";
    console.log(JSON.stringify({ snapshotId, jobId, url: `${base}/en/snapshots/${snapshotId}` }));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
