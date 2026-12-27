import { and, eq, sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";
import { indexJobs, snapshots } from "@/infrastructure/db";

export const MAX_ATTEMPTS = 3;
/** A running job whose heartbeat is older than this is considered abandoned. */
export const STALE_AFTER_SECONDS = 120;

export interface Lease {
  jobId: string;
  leaseVersion: number;
  snapshotId: string;
  attempts: number;
}

/** The job was re-leased by another worker; this worker must stop touching it. */
export class LeaseLostError extends Error {
  constructor(jobId: string) {
    super(`Lease lost for job ${jobId}`);
    this.name = "LeaseLostError";
  }
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Atomically claims the oldest runnable job (plan §7.4).
 * SKIP LOCKED lets several workers poll without blocking each other.
 */
export async function claimJob(db: Database, workerId: string): Promise<Lease | null> {
  const rows = await db.execute<{ id: string; lease_version: string; snapshot_id: string; attempts: number }>(sql`
    UPDATE index_jobs
       SET lease_version = lease_version + 1,
           attempts = attempts + 1,
           locked_by = ${workerId},
           locked_at = now(),
           heartbeat_at = now(),
           updated_at = now(),
           status = 'running'
     WHERE id = (
       SELECT id FROM index_jobs
        WHERE (status = 'queued' AND run_after <= now())
           OR (status = 'running' AND heartbeat_at < now() - make_interval(secs => ${STALE_AFTER_SECONDS}))
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1)
    RETURNING id, lease_version, snapshot_id, attempts`);
  const row = rows[0];
  if (!row) return null;
  return { jobId: row.id, leaseVersion: Number(row.lease_version), snapshotId: row.snapshot_id, attempts: row.attempts };
}

/**
 * Runs `fn` in a transaction that first re-checks the lease (fencing).
 * If another worker has taken the job, nothing is written and LeaseLostError is thrown.
 */
export async function withLease<T>(db: Database, lease: Lease, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const rows = await tx.execute(sql`
      SELECT 1 FROM index_jobs
       WHERE id = ${lease.jobId} AND lease_version = ${lease.leaseVersion}
       FOR UPDATE`);
    if (rows.length === 0) throw new LeaseLostError(lease.jobId);
    return fn(tx);
  });
}

export type ProgressDetail = NonNullable<typeof indexJobs.$inferSelect.progressDetail>;

export async function heartbeat(db: Database, lease: Lease, progress?: number, detail?: ProgressDetail): Promise<void> {
  await withLease(db, lease, async (tx) => {
    await tx
      .update(indexJobs)
      .set({
        heartbeatAt: sql`now()`,
        updatedAt: sql`now()`,
        ...(progress === undefined ? {} : { progress }),
        ...(detail === undefined ? {} : { progressDetail: detail }),
      })
      .where(eq(indexJobs.id, lease.jobId));
  });
}

export interface EnqueueInput {
  owner: string;
  name: string;
  description?: string | null;
  isDemo?: boolean;
  commitSha: string;
  indexVersion: string;
  stats?: Record<string, unknown>;
}

/** Idempotent: returns the existing snapshot/job for (repo, sha, index_version). */
export async function enqueueSnapshot(db: Database, input: EnqueueInput): Promise<{ snapshotId: string; jobId: string }> {
  return db.transaction(async (tx) => {
    // Raw SQL: the conflict target is an expression index (case-insensitive owner/name).
    const [repo] = await tx.execute<{ id: string }>(sql`
      INSERT INTO repositories (owner, name, description, is_demo)
      VALUES (${input.owner}, ${input.name}, ${input.description ?? null}, ${input.isDemo ?? false})
      ON CONFLICT ((lower(owner)), (lower(name)))
      DO UPDATE SET description = coalesce(excluded.description, repositories.description)
      RETURNING id`);
    if (!repo) throw new Error("repository upsert returned no row");

    const [inserted] = await tx
      .insert(snapshots)
      .values({ repositoryId: repo.id, commitSha: input.commitSha, indexVersion: input.indexVersion, stats: input.stats ?? {} })
      .onConflictDoNothing()
      .returning({ id: snapshots.id });

    const snapshotId =
      inserted?.id ??
      (
        await tx
          .select({ id: snapshots.id })
          .from(snapshots)
          .where(
            and(
              eq(snapshots.repositoryId, repo.id),
              eq(snapshots.commitSha, input.commitSha),
              eq(snapshots.indexVersion, input.indexVersion),
            ),
          )
      )[0]?.id;
    if (!snapshotId) throw new Error("snapshot lookup failed");

    const [existingJob] = await tx
      .select({ id: indexJobs.id })
      .from(indexJobs)
      .where(eq(indexJobs.snapshotId, snapshotId))
      .orderBy(sql`${indexJobs.createdAt} desc`)
      .limit(1);
    if (existingJob) return { snapshotId, jobId: existingJob.id };

    const [job] = await tx.insert(indexJobs).values({ snapshotId }).returning({ id: indexJobs.id });
    if (!job) throw new Error("job insert returned no row");
    return { snapshotId, jobId: job.id };
  });
}
