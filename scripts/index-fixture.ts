import { hostname } from "node:os";
import { env, resolveEmbeddings } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { FakeRepositorySource } from "@/infrastructure/github";
import { createLogger } from "@/infrastructure/logger";
import { claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob, stageDepsFromEnv } from "@/modules/indexing";
import { FIXTURE_NAME, FIXTURE_OWNER, FIXTURE_SHA, buildFixtureArchive } from "./lib/fixture-repo";

/**
 * Indexes the built-in fixture repository in-process with the real pipeline
 * and the configured embedding provider (fake unless EMBEDDING_PROVIDER=cloudflare).
 * Usage: pnpm index:fixture
 */
async function main(): Promise<void> {
  const config = env();
  const log = createLogger(config.LOG_LEVEL, { proc: "index-fixture" });
  const embeddings = resolveEmbeddings(config);
  const source = new FakeRepositorySource();
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: "RepoMind fixture repository", licenseSpdx: "MIT", defaultBranch: "main", commitSha: FIXTURE_SHA }, await buildFixtureArchive());
  const handle = createDb(config.DATABASE_URL, { max: 3 });
  try {
    const { snapshotId } = await enqueueSnapshot(handle.db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: "RepoMind fixture repository", commitSha: FIXTURE_SHA, indexVersion: indexVersion(embeddings) });
    const workerId = `${hostname()}:${process.pid}:fixture`;
    const runners = realStageRunners(stageDepsFromEnv(config, handle.db, embeddings, source, log));
    const started = Date.now();
    const lease = await claimJob(handle.db, workerId);
    if (!lease) throw new Error("fixture job is not claimable (already ready, or waiting for a retry)");
    if (lease.snapshotId !== snapshotId) throw new Error("another job is queued first; run `pnpm worker` for it");
    const outcome = await runJob(handle.db, lease, runners, log);
    console.log(JSON.stringify({ snapshotId, outcome, ms: Date.now() - started, url: `${config.PUBLIC_BASE_URL ?? "http://localhost:3000"}/en/snapshots/${snapshotId}` }));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
