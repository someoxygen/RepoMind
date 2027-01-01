import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS, indexJobs, snapshots } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource, type RepositoryMetadata, type RepositorySource } from "@/infrastructure/github";
import { enqueueSnapshot, indexVersion } from "@/modules/indexing";
import { submitRepository } from "@/modules/repository";
import { hashIp } from "@/modules/usage";
import { openTestDb, resetDb } from "./helpers";

const handle = openTestDb();
const { db } = handle;
beforeEach(() => resetDb(handle));
afterAll(() => handle.close());

const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
const limits = { submitPerMinute: 5, submitPerDay: 20, newIndexPerDay: 3 };

/** Counts every request that would reach GitHub. */
class CountingSource implements RepositorySource {
  readonly id = "counting";
  calls = 0;
  private inner = new FakeRepositorySource();
  add(meta: RepositoryMetadata) {
    this.inner.add(meta);
  }
  getMetadata(owner: string, name: string) {
    this.calls++;
    return this.inner.getMetadata(owner, name);
  }
  fetchArchive(owner: string, name: string, sha: string) {
    return this.inner.fetchArchive(owner, name, sha);
  }
}

const meta = (owner: string, name: string, sha = "a".repeat(40)): RepositoryMetadata => ({ owner, name, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: sha });
const ip = (n: number) => hashIp(`203.0.113.${n}`, undefined);

describe("submitRepository", () => {
  it("rejects non-GitHub URLs without any request", async () => {
    const source = new CountingSource();
    const r = await submitRepository({ db, repositories: source, embeddings, indexingEnabled: true, limits }, "https://gitlab.com/a/b", ip(1));
    expect(r).toEqual({ ok: false, code: "INVALID_URL" });
    expect(source.calls).toBe(0);
  });

  it("enforces 5 submits per minute per IP before contacting GitHub", async () => {
    const source = new CountingSource();
    source.add(meta("acme", "lib"));
    const d = { db, repositories: source, embeddings, indexingEnabled: true, limits };
    const results = [];
    for (let i = 0; i < 7; i++) results.push(await submitRepository(d, "https://github.com/acme/lib", ip(2)));
    expect(results.slice(0, 5).every((r) => r.ok)).toBe(true);
    expect(results[5]).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(source.calls).toBe(5); // the refused attempts never reached GitHub
    // Another IP is not affected.
    expect((await submitRepository(d, "https://github.com/acme/lib", ip(3))).ok).toBe(true);
  });

  it("reuses an existing snapshot for the same commit and does not count it as a new index", async () => {
    const source = new CountingSource();
    for (const n of ["a", "b", "c", "d"]) source.add(meta("acme", n));
    const d = { db, repositories: source, embeddings, indexingEnabled: true, limits };
    const first = await submitRepository(d, "https://github.com/acme/a", ip(4));
    const again = await submitRepository(d, "https://github.com/ACME/A", ip(4));
    expect(first).toMatchObject({ ok: true, reused: false });
    expect(again).toMatchObject({ ok: true, reused: true, snapshotId: first.ok ? first.snapshotId : "" });
    expect(await submitRepository(d, "https://github.com/acme/b", ip(4))).toMatchObject({ ok: true, reused: false });
    expect(await submitRepository(d, "https://github.com/acme/c", ip(4))).toMatchObject({ ok: true, reused: false });
    // Fourth new index for this IP today is refused (3/day).
    expect(await submitRepository(d, "https://github.com/acme/d", ip(4))).toMatchObject({ ok: false, code: "RATE_LIMITED" });
  });

  it("with indexing disabled never contacts GitHub and only serves ready demo snapshots", async () => {
    const source = new CountingSource();
    const d = { db, repositories: source, embeddings, indexingEnabled: false, limits };
    expect(await submitRepository(d, "https://github.com/someone/else", ip(5))).toEqual({ ok: false, code: "INDEXING_DISABLED" });
    expect(await submitRepository(d, "https://github.com/axios/axios", ip(5))).toEqual({ ok: false, code: "INDEXING_DISABLED" });

    const { snapshotId } = await enqueueSnapshot(db, { owner: "axios", name: "axios", commitSha: "b".repeat(40), indexVersion: indexVersion(embeddings), isDemo: true });
    await db.update(snapshots).set({ status: "ready", readyAt: sql`now()` }).where(eq(snapshots.id, snapshotId));
    expect(await submitRepository(d, "https://github.com/Axios/Axios", ip(5))).toEqual({ ok: true, snapshotId, reused: true });
    expect(source.calls).toBe(0);

    // Stage 6: the live site has no provider keys and builds no providers (POST /api/repositories).
    const keyless = { db, indexingEnabled: false, limits };
    expect(await submitRepository(keyless, "https://github.com/axios/axios", ip(7))).toEqual({ ok: true, snapshotId, reused: true });
    expect(await submitRepository(keyless, "https://github.com/someone/else", ip(7))).toEqual({ ok: false, code: "INDEXING_DISABLED" });
    await expect(submitRepository({ ...keyless, indexingEnabled: true }, "https://github.com/someone/else", ip(8))).rejects.toThrow(/providers are required/);
  });

  describe("resubmitting a failed snapshot (plan §7.6)", () => {
    async function failedSnapshot(d: Parameters<typeof submitRepository>[0], url: string, errorCode: string, ipN: number) {
      const first = await submitRepository(d, url, ip(ipN));
      if (!first.ok) throw new Error("setup submit failed");
      await db.update(snapshots).set({ status: "failed", errorCode, lastCompletedStage: "parsing" }).where(eq(snapshots.id, first.snapshotId));
      await db.update(indexJobs).set({ status: "failed", attempts: 3, errorCode, runAfter: sql`now() + interval '1 day'` }).where(eq(indexJobs.snapshotId, first.snapshotId));
      return first.snapshotId;
    }

    it("requeues the same snapshot, resets attempts and keeps the completed stage", async () => {
      const source = new CountingSource();
      source.add(meta("acme", "retry"));
      const d = { db, repositories: source, embeddings, indexingEnabled: true, limits };
      const snapshotId = await failedSnapshot(d, "https://github.com/acme/retry", "MAX_ATTEMPTS", 10);

      const again = await submitRepository(d, "https://github.com/acme/retry", ip(11));
      expect(again).toEqual({ ok: true, snapshotId, reused: false });
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
      expect(snap).toMatchObject({ status: "queued", errorCode: null, lastCompletedStage: "parsing" });
      const jobs = await db.select().from(indexJobs).where(eq(indexJobs.snapshotId, snapshotId));
      expect(jobs).toHaveLength(1); // the same job, not a second one
      expect(jobs[0]).toMatchObject({ status: "queued", attempts: 0, errorCode: null });
      expect(jobs[0]!.runAfter.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    });

    it("does not requeue a snapshot whose error is about the input", async () => {
      const source = new CountingSource();
      source.add(meta("acme", "huge"));
      const d = { db, repositories: source, embeddings, indexingEnabled: true, limits };
      const snapshotId = await failedSnapshot(d, "https://github.com/acme/huge", "ARCHIVE_TOO_LARGE", 12);
      expect(await submitRepository(d, "https://github.com/acme/huge", ip(13))).toEqual({ ok: true, snapshotId, reused: true });
      const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
      expect(snap).toMatchObject({ status: "failed", errorCode: "ARCHIVE_TOO_LARGE" });
      const [job] = await db.select().from(indexJobs).where(eq(indexJobs.snapshotId, snapshotId));
      expect(job).toMatchObject({ status: "failed", attempts: 3 });
    });

    it("counts a requeue against the per-IP daily index limit", async () => {
      const source = new CountingSource();
      for (const n of ["r1", "r2", "r3", "r4"]) source.add(meta("acme", n));
      const d = { db, repositories: source, embeddings, indexingEnabled: true, limits };
      const failed = await failedSnapshot(d, "https://github.com/acme/r1", "UPSTREAM_ERROR", 14);
      // ip(15) uses its 3 index slots: two new repos and one requeue.
      expect(await submitRepository(d, "https://github.com/acme/r2", ip(15))).toMatchObject({ ok: true, reused: false });
      expect(await submitRepository(d, "https://github.com/acme/r3", ip(15))).toMatchObject({ ok: true, reused: false });
      expect(await submitRepository(d, "https://github.com/acme/r1", ip(15))).toEqual({ ok: true, snapshotId: failed, reused: false });
      // Put it back to failed: the fourth index attempt today is refused and nothing changes.
      await db.update(snapshots).set({ status: "failed", errorCode: "UPSTREAM_ERROR" }).where(eq(snapshots.id, failed));
      await db.update(indexJobs).set({ status: "failed", attempts: 3 }).where(eq(indexJobs.snapshotId, failed));
      expect(await submitRepository(d, "https://github.com/acme/r1", ip(15))).toMatchObject({ ok: false, code: "RATE_LIMITED" });
      const [job] = await db.select().from(indexJobs).where(eq(indexJobs.snapshotId, failed));
      expect(job).toMatchObject({ status: "failed", attempts: 3 });
      // The submit limits stay in force too: 5/min per IP.
      expect(await submitRepository(d, "https://github.com/acme/r4", ip(15))).toMatchObject({ ok: false, code: "RATE_LIMITED" });
      expect(await submitRepository(d, "https://github.com/acme/r4", ip(15))).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    });
  });

  it("maps a missing repository to REPO_NOT_FOUND", async () => {
    const r = await submitRepository({ db, repositories: new CountingSource(), embeddings, indexingEnabled: true, limits }, "https://github.com/nobody/nothing", ip(6));
    expect(r).toEqual({ ok: false, code: "REPO_NOT_FOUND" });
  });
});
