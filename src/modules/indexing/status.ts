import { desc, eq } from "drizzle-orm";
import type { Database, IndexStage, JobStatus, SnapshotStatus } from "@/infrastructure/db";
import { indexJobs, repositories, snapshots } from "@/infrastructure/db";

export interface SnapshotStatusView {
  id: string;
  repository: { owner: string; name: string; isDemo: boolean };
  commitSha: string;
  status: SnapshotStatus;
  lastCompletedStage: IndexStage | null;
  errorCode: string | null;
  isFake: boolean;
  createdAt: string;
  readyAt: string | null;
  job: { status: JobStatus; stage: IndexStage | null; progress: number; attempts: number; errorCode: string | null } | null;
}

export async function getSnapshotStatus(db: Database, snapshotId: string): Promise<SnapshotStatusView | null> {
  const [row] = await db
    .select({
      id: snapshots.id,
      owner: repositories.owner,
      name: repositories.name,
      isDemo: repositories.isDemo,
      commitSha: snapshots.commitSha,
      status: snapshots.status,
      lastCompletedStage: snapshots.lastCompletedStage,
      errorCode: snapshots.errorCode,
      stats: snapshots.stats,
      createdAt: snapshots.createdAt,
      readyAt: snapshots.readyAt,
    })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(eq(snapshots.id, snapshotId));
  if (!row) return null;

  const [job] = await db
    .select({
      status: indexJobs.status,
      stage: indexJobs.stage,
      progress: indexJobs.progress,
      attempts: indexJobs.attempts,
      errorCode: indexJobs.errorCode,
    })
    .from(indexJobs)
    .where(eq(indexJobs.snapshotId, snapshotId))
    .orderBy(desc(indexJobs.createdAt))
    .limit(1);

  return {
    id: row.id,
    repository: { owner: row.owner, name: row.name, isDemo: row.isDemo },
    commitSha: row.commitSha,
    status: row.status,
    lastCompletedStage: row.lastCompletedStage,
    errorCode: row.errorCode,
    isFake: row.stats["fake"] === true,
    createdAt: row.createdAt.toISOString(),
    readyAt: row.readyAt?.toISOString() ?? null,
    job: job ?? null,
  };
}
