import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import { createDb, indexJobs, snapshots } from "@/infrastructure/db";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { GitHubRepositorySource } from "@/infrastructure/github";
import { enqueueSnapshot, indexVersion } from "@/modules/indexing";

/**
 * Acceptance check (Stage 2, item 11): for each stage, start a real worker
 * process on a real repository, hard-kill it (TerminateProcess/SIGKILL) while
 * that stage runs, restart it and let it finish. Then report duplicates and
 * every text sent for embedding across both processes.
 * The 2-minute stale-lease wait after a crash is shortened by moving
 * heartbeat_at into the past (the only simulated step).
 * Uses the test database only. Usage: pnpm interrupt:demo [owner/name]
 */
const DB = process.env.TEST_DATABASE_URL ?? "postgres://repomind:repomind@127.0.0.1:54329/repomind_test";
const [owner, name] = (process.argv[2] ?? "axios/axios").split("/") as [string, string];
const STAGES = ["downloading", "parsing", "embedding", "analyzing"] as const;

async function main() {
  const handle = createDb(DB, { max: 2 });
  const { db } = handle;
  const meta = await new GitHubRepositorySource(process.env.GITHUB_TOKEN || undefined).getMetadata(owner, name);
  const version = indexVersion(new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS));
  const report = [];
  try {
    for (const stage of STAGES) {
      await db.execute(sql`TRUNCATE repositories, snapshots, index_jobs, quota_counters, quota_reservations, usage_events RESTART IDENTITY CASCADE`);
      const { snapshotId, jobId } = await enqueueSnapshot(db, { owner: meta.owner, name: meta.name, commitSha: meta.commitSha, indexVersion: version });
      let texts = 0;
      let batches = 0;
      const count = (line: string) => {
        if (!line.includes('"embedding batch"')) return;
        const m = /"texts":(\d+)/.exec(line);
        if (m) {
          texts += Number(m[1]);
          batches++;
        }
      };

      // Run 1: kill inside the stage. For embedding, after at least one batch was written.
      const first = startWorker(count);
      const started = Date.now();
      for (;;) {
        await sleep(stage === "downloading" ? 20 : 50);
        const [row] = await db.select({ status: snapshots.status }).from(snapshots).where(eq(snapshots.id, snapshotId));
        if (row?.status === stage && (stage !== "embedding" || batches >= 2)) break;
        if (row?.status === "ready" || Date.now() - started > 600_000) throw new Error(`missed stage ${stage}`);
      }
      first.kill("SIGKILL");
      await new Promise((r) => first.once("exit", r));
      const [mid] = await db.select({ last: snapshots.lastCompletedStage }).from(snapshots).where(eq(snapshots.id, snapshotId));
      const embeddedAtKill = (await db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM chunks WHERE snapshot_id = ${snapshotId} AND embedding IS NOT NULL`))[0]!.n;
      const textsBeforeKill = texts;

      // Crash recovery: the lease would go stale after 2 minutes; simulate that wait.
      await db.update(indexJobs).set({ heartbeatAt: sql`now() - interval '10 minutes'` }).where(eq(indexJobs.id, jobId));
      const second = startWorker(count);
      for (;;) {
        await sleep(200);
        const [row] = await db.select({ status: snapshots.status }).from(snapshots).where(eq(snapshots.id, snapshotId));
        if (row?.status === "ready" || row?.status === "failed") break;
      }
      second.kill("SIGKILL");
      await new Promise((r) => second.once("exit", r));

      const [c] = await db.execute<{ files: number; distinct_paths: number; chunks: number; distinct_chunks: number; unique_inputs: number; embedded: number; modules: number; status: string; attempts: number; lease: number }>(sql`
        SELECT (SELECT count(*)::int FROM files WHERE snapshot_id = ${snapshotId}) files,
               (SELECT count(DISTINCT path)::int FROM files WHERE snapshot_id = ${snapshotId}) distinct_paths,
               (SELECT count(*)::int FROM chunks WHERE snapshot_id = ${snapshotId}) chunks,
               (SELECT count(DISTINCT (file_id, start_line, end_line, content_hash))::int FROM chunks WHERE snapshot_id = ${snapshotId}) distinct_chunks,
               (SELECT count(DISTINCT embedding_input_hash)::int FROM chunks WHERE snapshot_id = ${snapshotId}) unique_inputs,
               (SELECT count(*)::int FROM chunks WHERE snapshot_id = ${snapshotId} AND embedding IS NOT NULL) embedded,
               (SELECT count(*)::int FROM modules WHERE snapshot_id = ${snapshotId}) modules,
               (SELECT status FROM snapshots WHERE id = ${snapshotId}) status,
               (SELECT attempts FROM index_jobs WHERE id = ${jobId}) attempts,
               (SELECT lease_version FROM index_jobs WHERE id = ${jobId}) lease`);
      report.push({
        killedDuring: stage,
        lastCompletedAtKill: mid?.last ?? null,
        embeddedChunksAtKill: embeddedAtKill,
        textsSentBeforeKill: textsBeforeKill,
        ...c,
        textsSentTotal: texts,
        wastedTexts: texts - c!.unique_inputs,
        duplicates: c!.chunks - c!.distinct_chunks + (c!.files - c!.distinct_paths),
      });
      console.error(`stage ${stage}: done`);
    }
    console.log(JSON.stringify({ repo: `${meta.owner}/${meta.name}`, commit: meta.commitSha, runs: report }, null, 2));
  } finally {
    await handle.close();
  }
}

function startWorker(onLine: (line: string) => void): ChildProcess {
  const child = spawn(process.execPath, ["--import", "tsx", "src/worker/main.ts"], {
    env: { ...process.env, APP_PROFILE: "fake", REPOSITORY_SOURCE: "github", EMBEDDING_PROVIDER: "fake", DATABASE_URL: DB, WORKER_POLL_MS: "100", LOG_LEVEL: "debug" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buf = "";
  child.stdout!.on("data", (d: Buffer) => {
    buf += d.toString();
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    lines.forEach(onLine);
  });
  return child;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
