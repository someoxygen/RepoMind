import { eq, sql } from "drizzle-orm";
import type { Database, IndexStage } from "@/infrastructure/db";
import { INDEX_STAGES, indexJobs, snapshots } from "@/infrastructure/db";
import type { Logger } from "@/infrastructure/logger";
import { type Lease, LeaseLostError, MAX_ATTEMPTS, heartbeat, withLease } from "./queue";

export interface StageContext {
  lease: Lease;
  signal: AbortSignal;
  /** Reports 0..100 progress for the current stage; also refreshes the heartbeat. */
  progress(percent: number): Promise<void>;
}

export type StageRunner = (ctx: StageContext) => Promise<void>;
export type StageRunners = Record<IndexStage, StageRunner>;

/** An error that retrying cannot fix (plan §7.6). */
export class PermanentIndexError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "PermanentIndexError";
  }
}

/** Stages still to run after `lastCompleted` (resume point). */
export function remainingStages(lastCompleted: IndexStage | null): IndexStage[] {
  if (lastCompleted === null) return [...INDEX_STAGES];
  return INDEX_STAGES.slice(INDEX_STAGES.indexOf(lastCompleted) + 1);
}

/** Exponential backoff for retry n (1-based): 5 s, 10 s, 20 s, ... */
export function backoffSeconds(attempt: number): number {
  return 5 * 2 ** Math.max(0, attempt - 1);
}

export type JobOutcome = "ready" | "retry" | "failed" | "lease_lost";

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
      if (signal.aborted) throw new Error("aborted");
      await withLease(db, lease, async (tx) => {
        await tx.update(indexJobs).set({ stage, progress: 0, updatedAt: sql`now()` }).where(eq(indexJobs.id, lease.jobId));
        await tx.update(snapshots).set({ status: stage }).where(eq(snapshots.id, lease.snapshotId));
      });

      await runners[stage]({ lease, signal, progress: (p) => heartbeat(db, lease, clampPercent(p)) });

      // Stage boundary: record progress atomically so a retry resumes after this stage.
      await withLease(db, lease, async (tx) => {
        await tx.update(snapshots).set({ lastCompletedStage: stage }).where(eq(snapshots.id, lease.snapshotId));
        await tx.update(indexJobs).set({ progress: 100, updatedAt: sql`now()` }).where(eq(indexJobs.id, lease.jobId));
      });
      jobLog.info("stage completed", { stage });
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
    if (error instanceof LeaseLostError) {
      jobLog.warn("lease lost; stopping without writing");
      return "lease_lost";
    }
    const code = error instanceof PermanentIndexError ? error.code : "STAGE_FAILED";
    const permanent = error instanceof PermanentIndexError || lease.attempts >= MAX_ATTEMPTS;
    try {
      if (permanent) {
        await finishFailed(db, lease, code);
        jobLog.error("job failed", { code });
        return "failed";
      }
      await withLease(db, lease, async (tx) => {
        await tx
          .update(indexJobs)
          .set({
            status: "queued",
            lockedBy: null,
            errorCode: code,
            runAfter: sql`now() + make_interval(secs => ${backoffSeconds(lease.attempts)})`,
            updatedAt: sql`now()`,
          })
          .where(eq(indexJobs.id, lease.jobId));
      });
      jobLog.warn("job will be retried", { code });
      return "retry";
    } catch (inner) {
      if (inner instanceof LeaseLostError) return "lease_lost";
      throw inner;
    }
  }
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
