import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { env, resolveProviders } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { createLogger } from "@/infrastructure/logger";
import { buildRouter } from "@/modules/answer";
import { claimJob, fakeStageRunners, isFakeSnapshot, realStageRunners, runJob, stageDepsFromEnv } from "@/modules/indexing";

/**
 * Worker process: polls the Postgres queue and runs indexing jobs.
 * Real pipeline (download, parse, embed, analyze); jobs labelled fake run timed placeholders.
 * `--until-idle` exits when the queue is empty.
 */
async function main(): Promise<void> {
  const config = env();
  const log = createLogger(config.LOG_LEVEL, { proc: "worker" });
  const providers = resolveProviders(config); // fails fast on a bad profile or model allowlist
  const handle = createDb(config.DATABASE_URL, { max: 3 });
  const workerId = `${hostname()}:${process.pid}`;
  const untilIdle = process.argv.includes("--until-idle");
  const fakeRunners = fakeStageRunners(config.FAKE_STAGE_MS);
  // Stage 4: the analyze chain (Hydrogen -> 3.5 Flash-Lite in the free profile; the fake LLM in dev/CI).
  const analysisRouter = buildRouter(config, handle.db, providers.llm);
  const realRunners = realStageRunners({ ...stageDepsFromEnv(config, handle.db, providers.embeddings, providers.repositories, log), analysisRouter });

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      log.info("shutdown requested", { signal });
      stop.abort();
    });
  }

  log.info("worker started", {
    workerId,
    profile: providers.profile,
    llm: providers.choice.llm,
    embeddings: providers.choice.embedding,
    repositories: providers.choice.repository,
  });
  while (!stop.signal.aborted) {
    try {
      const lease = await claimJob(handle.db, workerId);
      if (!lease) {
        // --until-idle: one-off runs (e.g. `pnpm worker --until-idle` after `pnpm analysis:rerun`).
        if (untilIdle) break;
        await sleep(config.WORKER_POLL_MS, undefined, { signal: stop.signal }).catch(() => {});
        continue;
      }
      const runners = (await isFakeSnapshot(handle.db, lease.snapshotId)) ? fakeRunners : realRunners;
      const outcome = await runJob(handle.db, lease, runners, log, stop.signal);
      log.info("job finished", { jobId: lease.jobId, outcome });
    } catch (error) {
      log.error("worker loop error", { error: error instanceof Error ? error.name : "unknown" });
      await sleep(config.WORKER_POLL_MS * 5, undefined, { signal: stop.signal }).catch(() => {});
    }
  }
  await handle.close();
  log.info("worker stopped");
}

main().catch((error: unknown) => {
  // Config errors list keys only, never values.
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
