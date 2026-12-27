import { eq, sql } from "drizzle-orm";
import type { Database, IndexStage } from "@/infrastructure/db";
import { INDEX_STAGES, indexJobs, snapshots } from "@/infrastructure/db";
import type { Logger } from "@/infrastructure/logger";
import { PermanentIndexError, QuotaDeferredError } from "./errors";
import { type Lease, LeaseLostError, MAX_ATTEMPTS, type ProgressDetail, heartbeat, withLease } from "./queue";

export interface StageContext {
  lease: Lease;
  signal: AbortSignal;
  /** Reports 0..100 progress (+ real units) for the current stage; also refreshes the heartbeat and checks the lease. */
  progress(percent: number, detail?: ProgressDetail): Promise<void>;
}

export type StageRunner = (ctx: StageContext) => Promise<void>;
export type StageRunners = Record<IndexStage, StageRunner>;

/** Stages still to run after `lastCompleted` (resume point). */
export function remainingStages(lastCompleted: IndexStage | null): IndexStage[] {
  if (lastCompleted === null) return [...INDEX_STAGES];
  return INDEX_STAGES.slice(INDEX_STAGES.indexOf(lastCompleted) + 1);
}

/** Exponential backoff for retry n (1-based): 5 s, 10 s, 20 s, ... */
export function backoffSeconds(attempt: number): number {
  return 5 * 2 ** Math.max(0, attempt - 1);
}

export type JobOutcome = "ready" | "retry" | "deferred" | "released" | "failed" | "lease_lost";

export async function runJob(
  db: Database,
  lease: Lease,
  runners: StageRunners,
  log: Logger,
  signal: AbortSignal = new AbortController().signal,
): Promise<JobOutcome> {
  const jobLog = log.child({ jobId: lease.jobId, snapshotId: lease.snapshotId, attempt: lease.attempts });
  try {
    if (lease.attempts > MAX_ATTEMPTS) {
      await finishFailed(db, lease, "MAX_ATTEMPTS");
      jobLog.warn("job exceeded max attempts");
      return "failed";
    }

    const [snapshot] = await db
      .select({ lastCompletedStage: snapshots.lastCompletedStage })
      .from(snapshots)
      .where(eq(snapshots.id, lease.snapshotId));
    if (!snapshot) throw new PermanentIndexError("SNAPSHOT_MISSING");

    const stages = remainingStages(snapshot.lastCompletedStage);
    jobLog.info("job started", { resumeFrom: stages[0] ?? "none" });

    for (const stage of stages) {
      if (signal.aborted) throw signal.reason ?? new Error("aborted");
      await withLease(db, lease, async (tx) => {
        await tx.update(indexJobs).set({ stage, progress: 0, progressDetail: null, errorCode: null, updatedAt: sql`now()` }).where(eq(indexJobs.id, lease.jobId));
        await tx.update(snapshots).set({ status: stage }).where(eq(snapshots.id, lease.snapshotId));
      });

      const started = Date.now();
      await runners[stage]({ lease, signal, progress: (p, detail) => heartbeat(db, lease, clampPercent(p), detail) });
      const ms = Date.now() - started;

      // Stage boundary: record progress atomically so a retry resumes after this stage.
      await withLease(db, lease, async (tx) => {
        await tx
          .update(snapshots)
          .set({
            lastCompletedStage: stage,
            // stats.durationsMs[stage] += ms (summed across resumed attempts)
            stats: sql`${snapshots.stats} || jsonb_build_object('durationsMs',
              coalesce(${snapshots.stats} -> 'durationsMs', '{}'::jsonb)
              || jsonb_build_object(${stage}::text, coalesce((${snapshots.stats} -> 'durationsMs' ->> ${stage}::text)::int, 0) + ${ms}::int))`,
          })
          .where(eq(snapshots.id, lease.snapshotId));
        await tx.update(indexJobs).set({ progress: 100, updatedAt: sql`now()` }).where(eq(indexJobs.id, lease.jobId));
      });
      jobLog.info("stage completed", { stage, ms });
    }

    await withLease(db, lease, async (tx) => {
      await tx
        .update(snapshots)
        .set({ status: "ready", readyAt: sql`now()`, errorCode: null })
        .where(eq(snapshots.id, lease.snapshotId));
      await tx
        .update(indexJobs)
        .set({ status: "done", lockedBy: null, errorCode: null, updatedAt: sql`now()` })
        .where(eq(indexJobs.id, lease.jobId));
    });
    jobLog.info("job ready");
    return "ready";
  } catch (error) {
    try {
      return await handleFailure(db, lease, error, signal, jobLog);
    } catch (inner) {
      if (inner instanceof LeaseLostError) return "lease_lost";
      throw inner;
    }
  }
}

async function handleFailure(db: Database, lease: Lease, error: unknown, signal: AbortSignal, jobLog: Logger): Promise<JobOutcome> {
  if (error instanceof LeaseLostError) {
    jobLog.warn("lease lost; stopping without writing");
    return "lease_lost";
  }

  // Graceful shutdown: hand the job back without spending an attempt.
  if (signal.aborted) {
    await requeue(db, lease, { runAfter: sql`now()`, errorCode: null, refundAttempt: true });
    jobLog.info("job released on shutdown");
    return "released";
  }

  // Daily embedding quota: wait for the reset; this is not a failure (plan §7.9).
  if (error instanceof QuotaDeferredError) {
    await requeue(db, lease, { runAfter: sql`${error.resumeAt.toISOString()}::timestamptz`, errorCode: "EMBEDDING_QUOTA", refundAttempt: true });
    jobLog.warn("job deferred until quota reset", { resumeAt: error.resumeAt.toISOString() });
    return "deferred";
  }

  const code = error instanceof PermanentIndexError ? error.code : "STAGE_FAILED";
  if (error instanceof PermanentIndexError || lease.attempts >= MAX_ATTEMPTS) {
    await finishFailed(db, lease, code);
    jobLog.error("job failed", { code, error: error instanceof Error ? error.name : "unknown" });
    return "failed";
  }
  await requeue(db, lease, {
    runAfter: sql`now() + make_interval(secs => ${backoffSeconds(lease.attempts)})`,
    errorCode: code,
    refundAttempt: false,
  });
  jobLog.warn("job will be retried", { code, error: error instanceof Error ? error.name : "unknown" });
  return "retry";
}

async function requeue(
  db: Database,
  lease: Lease,
  opts: { runAfter: ReturnType<typeof sql>; errorCode: string | null; refundAttempt: boolean },
): Promise<void> {
  await withLease(db, lease, async (tx) => {
    await tx
      .update(indexJobs)
      .set({
        status: "queued",
        lockedBy: null,
        errorCode: opts.errorCode,
        runAfter: opts.runAfter,
        ...(opts.refundAttempt ? { attempts: sql`greatest(${indexJobs.attempts} - 1, 0)` } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(indexJobs.id, lease.jobId));
  });
}

async function finishFailed(db: Database, lease: Lease, code: string): Promise<void> {
  await withLease(db, lease, async (tx) => {
    await tx.update(snapshots).set({ status: "failed", errorCode: code }).where(eq(snapshots.id, lease.snapshotId));
    await tx
      .update(indexJobs)
      .set({ status: "failed", lockedBy: null, errorCode: code, updatedAt: sql`now()` })
      .where(eq(indexJobs.id, lease.jobId));
  });
}

const clampPercent = (p: number) => Math.max(0, Math.min(100, Math.round(p)));
