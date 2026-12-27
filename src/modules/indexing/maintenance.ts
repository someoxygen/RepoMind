import { and, desc, eq, lt, sql } from "drizzle-orm";
import { type Database, INDEX_STAGES, type IndexStage, files, indexJobs, repositories, snapshots } from "@/infrastructure/db";
import { FILE_CLASS_VERSION, classifyFile } from "./classify";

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

/**
 * Operator retry for a failed (or queued, not running) job: attempts start over
 * and the job resumes after `last_completed_stage`, or from `from` when given
 * (e.g. "downloading" after a filter fix). Nothing is deleted; existing vectors
 * are kept by the parsing stage and reused by the embedding stage.
 */
export async function requeueJob(db: Database, snapshotId: string, from?: IndexStage): Promise<{ jobId: string; resumeAfter: IndexStage | null } | { error: "not_found" | "running" | "ready" }> {
  return db.transaction(async (tx) => {
    const [snap] = await tx.select({ status: snapshots.status, last: snapshots.lastCompletedStage }).from(snapshots).where(eq(snapshots.id, snapshotId)).for("update");
    if (!snap) return { error: "not_found" as const };
    if (snap.status === "ready") return { error: "ready" as const };
    const [job] = await tx.select({ id: indexJobs.id, status: indexJobs.status }).from(indexJobs).where(eq(indexJobs.snapshotId, snapshotId)).orderBy(desc(indexJobs.createdAt)).limit(1).for("update");
    if (!job) return { error: "not_found" as const };
    if (job.status === "running") return { error: "running" as const };

    // Resume point: never later than what is already done.
    const rank = (s: IndexStage | null) => (s === null ? -1 : INDEX_STAGES.indexOf(s));
    const wanted = from ? (INDEX_STAGES[INDEX_STAGES.indexOf(from) - 1] ?? null) : snap.last;
    const resumeAfter = rank(wanted) < rank(snap.last) ? wanted : snap.last;
    await tx.update(snapshots).set({ status: "queued", errorCode: null, lastCompletedStage: resumeAfter }).where(eq(snapshots.id, snapshotId));
    await tx
      .update(indexJobs)
      .set({ status: "queued", attempts: 0, errorCode: null, runAfter: sql`now()`, progress: 0, progressDetail: null, lockedBy: null, lockedAt: null, updatedAt: sql`now()` })
      .where(eq(indexJobs.id, job.id));
    return { jobId: job.id, resumeAfter };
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

/**
 * Brings files.kind/doc_group/doc_lang up to FILE_CLASS_VERSION for existing
 * snapshots (all, or one). Path-only and in place: chunks, vectors and file
 * ids are not touched, so nothing is re-embedded. Returns updated counts.
 */
export async function classifySnapshotFiles(db: Database, opts: { snapshotId?: string; force?: boolean } = {}): Promise<{ snapshotId: string; files: number; changed: number }[]> {
  const targets = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .where(
      and(
        opts.snapshotId ? eq(snapshots.id, opts.snapshotId) : undefined,
        opts.force ? undefined : sql`${snapshots.fileClassVersion} IS DISTINCT FROM ${FILE_CLASS_VERSION}`,
      ),
    );
  const out = [];
  for (const { id } of targets) {
    const result = await db.transaction(async (tx) => {
      const rows = await tx.select({ id: files.id, path: files.path, kind: files.kind, docGroup: files.docGroup, docLang: files.docLang }).from(files).where(eq(files.snapshotId, id));
      const changes = rows.map((r) => ({ r, c: classifyFile(r.path) })).filter(({ r, c }) => r.kind !== c.kind || r.docGroup !== c.docGroup || r.docLang !== c.docLang);
      for (let i = 0; i < changes.length; i += 500) {
        const part = changes.slice(i, i + 500);
        // One UPDATE per slice: (id, kind, doc_group, doc_lang) rows joined by id.
        await tx.execute(sql`
          UPDATE files f SET kind = v.kind, doc_group = v.doc_group, doc_lang = v.doc_lang
            FROM jsonb_to_recordset(${JSON.stringify(part.map(({ r, c }) => ({ id: r.id, kind: c.kind, doc_group: c.docGroup, doc_lang: c.docLang })))}::jsonb)
                 AS v(id uuid, kind text, doc_group text, doc_lang text)
           WHERE f.id = v.id AND f.snapshot_id = ${id}`);
      }
      await tx.update(snapshots).set({ fileClassVersion: FILE_CLASS_VERSION }).where(eq(snapshots.id, id));
      return { snapshotId: id, files: rows.length, changed: changes.length };
    });
    out.push(result);
  }
  return out;
}
