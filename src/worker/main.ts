import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { env, resolveProviders } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { createLogger } from "@/infrastructure/logger";
import { claimJob, fakeStageRunners, runJob } from "@/modules/indexing";

/**
 * Worker process: polls the Postgres queue and runs indexing jobs.
 * Stage 1: every stage is a timed placeholder (fake pipeline).
 */
async function main(): Promise<void> {
  const config = env();
  const log = createLogger(config.LOG_LEVEL, { proc: "worker" });
  const providers = resolveProviders(config); // fails fast on a bad profile or model allowlist
  const handle = createDb(config.DATABASE_URL, { max: 3 });
  const workerId = `${hostname()}:${process.pid}`;
  const runners = fakeStageRunners(config.FAKE_STAGE_MS);

  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      log.info("shutdown requested", { signal });
      stop.abort();
    });
  }

  log.info("worker started", { workerId, profile: providers.profile });
  while (!stop.signal.aborted) {
    try {
      const lease = await claimJob(handle.db, workerId);
      if (!lease) {
        await sleep(config.WORKER_POLL_MS, undefined, { signal: stop.signal }).catch(() => {});
        continue;
      }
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
