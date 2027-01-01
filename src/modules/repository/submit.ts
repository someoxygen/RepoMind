import { and, desc, eq, sql } from "drizzle-orm";
import { type Database, repositories, snapshots } from "@/infrastructure/db";
import type { EmbeddingProvider } from "@/infrastructure/embeddings";
import { GitHubRateLimitError, RepositoryNotFoundError, type RepositorySource } from "@/infrastructure/github";
import { enqueueSnapshot, indexVersion, isResubmittable, requeueJob } from "@/modules/indexing";
import { type RateWindow, hitRateLimit } from "@/modules/usage";
import { parseGitHubUrl } from "@/contracts/github-url";
import { DEMO_REPOSITORIES } from "./demo-repos";

export type SubmitResult =
  | { ok: true; snapshotId: string; reused: boolean }
  | { ok: false; code: "INVALID_URL" | "INDEXING_DISABLED" | "RATE_LIMITED" | "REPO_NOT_FOUND" | "UPSTREAM_UNAVAILABLE"; retryAfterSeconds?: number };

export interface SubmitDeps {
  db: Database;
  /** Needed only with indexingEnabled: the live site runs without provider keys (Stage 6). */
  repositories?: RepositorySource;
  embeddings?: EmbeddingProvider;
  indexingEnabled: boolean;
  /** Plan §7 step 2 (defaults 5/min, 20/day submits; 3 new indexes/day per IP). */
  limits: { submitPerMinute: number; submitPerDay: number; newIndexPerDay: number };
}

/**
 * Plan §7 steps 1-3: validate the URL, rate-limit before any GitHub request,
 * pin the default branch to a commit, then reuse or enqueue the snapshot.
 * With indexing disabled (live site) GitHub is never contacted: only
 * published demo repositories are matched by owner/name.
 */
export async function submitRepository(deps: SubmitDeps, url: string, ipHash: string): Promise<SubmitResult> {
  const ref = parseGitHubUrl(url);
  if (!ref) return { ok: false, code: "INVALID_URL" };

  const submitWindows: RateWindow[] = [
    { window: "minute", max: deps.limits.submitPerMinute },
    { window: "day", max: deps.limits.submitPerDay },
  ];
  const limit = await hitRateLimit(deps.db, ipHash, "repo_submit", submitWindows);
  if (!limit.allowed) return { ok: false, code: "RATE_LIMITED", retryAfterSeconds: limit.retryAfterSeconds };

  if (!deps.indexingEnabled) {
    const isDemo = DEMO_REPOSITORIES.some((d) => d.owner.toLowerCase() === ref.owner.toLowerCase() && d.name.toLowerCase() === ref.name.toLowerCase());
    const ready = isDemo ? await latestReady(deps.db, ref.owner, ref.name) : null;
    return ready ? { ok: true, snapshotId: ready, reused: true } : { ok: false, code: "INDEXING_DISABLED" };
  }

  if (!deps.repositories || !deps.embeddings) throw new Error("submitRepository: providers are required when indexing is enabled");
  const providers = { repositories: deps.repositories, embeddings: deps.embeddings };
  let meta;
  try {
    meta = await providers.repositories.getMetadata(ref.owner, ref.name);
  } catch (error) {
    if (error instanceof RepositoryNotFoundError) return { ok: false, code: "REPO_NOT_FOUND" };
    if (error instanceof GitHubRateLimitError) {
      const retry = error.resetAt ? Math.max(1, Math.ceil((error.resetAt.getTime() - Date.now()) / 1000)) : 60;
      return { ok: false, code: "UPSTREAM_UNAVAILABLE", retryAfterSeconds: retry };
    }
    throw error;
  }
  const version = indexVersion(providers.embeddings);

  const [existing] = await deps.db
    .select({ id: snapshots.id, status: snapshots.status, errorCode: snapshots.errorCode })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(and(sql`lower(${repositories.owner}) = lower(${meta.owner})`, sql`lower(${repositories.name}) = lower(${meta.name})`, eq(snapshots.commitSha, meta.commitSha), eq(snapshots.indexVersion, version)));
  // Plan §7.6: a failed snapshot of the same commit is requeued and resumes
  // after last_completed_stage (vectors kept), unless its error is about the
  // input itself. Requeuing is new indexing work, so the per-IP index limit applies.
  const retry = existing?.status === "failed" && isResubmittable(existing.errorCode);
  if (existing && !retry) {
    await deps.db.update(snapshots).set({ lastUsedAt: sql`now()` }).where(eq(snapshots.id, existing.id));
    return { ok: true, snapshotId: existing.id, reused: true };
  }

  const indexLimit = await hitRateLimit(deps.db, ipHash, "index", [{ window: "day", max: deps.limits.newIndexPerDay }]);
  if (!indexLimit.allowed) return { ok: false, code: "RATE_LIMITED", retryAfterSeconds: indexLimit.retryAfterSeconds };

  if (existing) {
    // Another request may have requeued it meanwhile; either way the snapshot is being worked on.
    await requeueJob(deps.db, existing.id);
    await deps.db.update(snapshots).set({ lastUsedAt: sql`now()` }).where(eq(snapshots.id, existing.id));
    return { ok: true, snapshotId: existing.id, reused: false };
  }

  const isDemo = DEMO_REPOSITORIES.some((d) => d.owner.toLowerCase() === meta.owner.toLowerCase() && d.name.toLowerCase() === meta.name.toLowerCase());
  const { snapshotId } = await enqueueSnapshot(deps.db, { owner: meta.owner, name: meta.name, description: meta.description, commitSha: meta.commitSha, indexVersion: version, isDemo });
  return { ok: true, snapshotId, reused: false };
}

async function latestReady(db: Database, owner: string, name: string): Promise<string | null> {
  const [row] = await db
    .select({ id: snapshots.id })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(and(sql`lower(${repositories.owner}) = lower(${owner})`, sql`lower(${repositories.name}) = lower(${name})`, eq(snapshots.status, "ready")))
    .orderBy(desc(snapshots.readyAt))
    .limit(1);
  return row?.id ?? null;
}
