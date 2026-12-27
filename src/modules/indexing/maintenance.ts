import { and, eq, lt, sql } from "drizzle-orm";
import { type Database, indexJobs, repositories, snapshots } from "@/infrastructure/db";

/**
 * Re-runs only the analyzing stage of a ready snapshot (e.g. in Stage 4 when
 * ANALYSIS_VERSION changes). Download, parsing and embeddings are untouched:
 * the job resumes after `embedding`.
 */
export async function requeueAnalysis(db: Database, snapshotId: string): Promise<{ jobId: string } | null> {
  return db.transaction(async (tx) => {
    const [snap] = await tx
      .update(snapshots)
      .set({ lastCompletedStage: "embedding", status: "analyzing" })
      .where(and(eq(snapshots.id, snapshotId), eq(snapshots.status, "ready")))
      .returning({ id: snapshots.id });
    if (!snap) return null;
    const [job] = await tx
      .insert(indexJobs)
      .values({ snapshotId, status: "queued" })
      .returning({ id: indexJobs.id });
    return { jobId: job!.id };
  });
}

export interface CleanupCandidate {
  snapshotId: string;
  owner: string;
  name: string;
  lastUsedAt: Date;
}

/**
 * Non-demo snapshots unused for `days` days (spec §4). Dry run by default;
 * deletion needs `confirm: true` and cascades to files, chunks, jobs, modules.
 */
export async function cleanupSnapshots(db: Database, opts: { days: number; confirm: boolean; now?: Date }): Promise<{ candidates: CleanupCandidate[]; deleted: number }> {
  const cutoff = new Date((opts.now ?? new Date()).getTime() - opts.days * 86_400_000);
  const candidates = await db
    .select({ snapshotId: snapshots.id, owner: repositories.owner, name: repositories.name, lastUsedAt: snapshots.lastUsedAt })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(and(eq(repositories.isDemo, false), lt(snapshots.lastUsedAt, cutoff)))
    .orderBy(snapshots.lastUsedAt);
  if (!opts.confirm || candidates.length === 0) return { candidates, deleted: 0 };

  const deleted = await db.transaction(async (tx) => {
    // Re-check inside the transaction: never delete a demo or a recently used snapshot.
    const rows = await tx.execute<{ id: string }>(sql`
      DELETE FROM snapshots s USING repositories r
       WHERE r.id = s.repository_id AND r.is_demo = false AND s.last_used_at < ${cutoff.toISOString()}::timestamptz
         AND s.id = ANY(${`{${candidates.map((c) => c.snapshotId).join(",")}}`}::uuid[])
      RETURNING s.id`);
    // Repositories left without snapshots are removed as well.
    await tx.execute(sql`DELETE FROM repositories r WHERE r.is_demo = false AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.repository_id = r.id)`);
    return rows.length;
  });
  return { candidates, deleted };
}
