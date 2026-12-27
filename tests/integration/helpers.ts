import { sql } from "drizzle-orm";
import { createDb, type DbHandle } from "@/infrastructure/db";
import type { StageRunners } from "@/modules/indexing";
import { TEST_DATABASE_URL } from "./test-db";

export function openTestDb(): DbHandle {
  return createDb(TEST_DATABASE_URL, { max: 5 });
}

export async function resetDb(handle: DbHandle): Promise<void> {
  await handle.db.execute(sql`TRUNCATE repositories, snapshots, index_jobs, quota_counters, quota_reservations, usage_events, model_cooldowns, rate_limits, query_embeddings RESTART IDENTITY CASCADE`);
}

/** Instant stage runners that record which stages ran. */
export function recordingRunners(
  ran: string[],
  overrides: Partial<StageRunners> = {},
): StageRunners {
  const make = (stage: keyof StageRunners) =>
    overrides[stage] ??
    (async (ctx) => {
      ran.push(stage);
      await ctx.progress(100);
    });
  return { downloading: make("downloading"), parsing: make("parsing"), embedding: make("embedding"), analyzing: make("analyzing") };
}

export const sampleInput = (sha = "abc123") => ({
  owner: "acme",
  name: "widget",
  commitSha: sha,
  indexVersion: "v1|fake:fake-hash-embedding|1024|chunker-v2",
  stats: { fake: true },
});
