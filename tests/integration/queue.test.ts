import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { indexJobs, snapshots } from "@/infrastructure/db";
import { silentLogger } from "@/infrastructure/logger";
import {
  LeaseLostError,
  claimJob,
  enqueueSnapshot,
  getSnapshotStatus,
  runJob,
  withLease,
} from "@/modules/indexing";
import { openTestDb, recordingRunners, resetDb, sampleInput } from "./helpers";

const handle = openTestDb();
const { db } = handle;

beforeEach(() => resetDb(handle));
afterAll(() => handle.close());

/** Makes a running job look abandoned (heartbeat older than the stale limit). */
const expireHeartbeat = (jobId: string) =>
  db.update(indexJobs).set({ heartbeatAt: sql`now() - interval '10 minutes'` }).where(eq(indexJobs.id, jobId));

describe("enqueueSnapshot", () => {
  it("is idempotent for the same (repo, sha, index_version), case-insensitive on owner/name", async () => {
    const a = await enqueueSnapshot(db, sampleInput());
    const b = await enqueueSnapshot(db, { ...sampleInput(), owner: "ACME", name: "Widget" });
    expect(b).toEqual(a);
    const c = await enqueueSnapshot(db, sampleInput("def456"));
    expect(c.snapshotId).not.toBe(a.snapshotId);
  });
});

describe("claimJob", () => {
  it("hands one job to exactly one of many concurrent workers", async () => {
    await enqueueSnapshot(db, sampleInput());
    const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => claimJob(db, `w${i}`)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.find(Boolean)?.leaseVersion).toBe(1);
  });

  it("respects run_after", async () => {
    const { jobId } = await enqueueSnapshot(db, sampleInput());
    await db.update(indexJobs).set({ runAfter: sql`now() + interval '1 hour'` }).where(eq(indexJobs.id, jobId));
    expect(await claimJob(db, "w")).toBeNull();
  });

  it("re-leases a job whose heartbeat is stale and bumps lease_version", async () => {
    const { jobId } = await enqueueSnapshot(db, sampleInput());
    const first = await claimJob(db, "w1");
    expect(await claimJob(db, "w2")).toBeNull(); // fresh heartbeat: not claimable
    await expireHeartbeat(jobId);
    const second = await claimJob(db, "w2");
    expect(second?.leaseVersion).toBe((first?.leaseVersion ?? 0) + 1);
  });
});

describe("lease fencing", () => {
  it("rejects writes from a worker whose lease was taken over", async () => {
    const { jobId, snapshotId } = await enqueueSnapshot(db, sampleInput());
    const stale = await claimJob(db, "old");
    await expireHeartbeat(jobId);
    await claimJob(db, "new");

    await expect(
      withLease(db, stale!, (tx) => tx.update(snapshots).set({ errorCode: "SHOULD_NOT_WRITE" }).where(eq(snapshots.id, snapshotId))),
    ).rejects.toBeInstanceOf(LeaseLostError);
    const [row] = await db.select({ errorCode: snapshots.errorCode }).from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(row?.errorCode).toBeNull();
  });

  it("stops a running pipeline without writing once the lease is lost", async () => {
    const { jobId, snapshotId } = await enqueueSnapshot(db, sampleInput());
    const lease = await claimJob(db, "old");
    const ran: string[] = [];
    const runners = recordingRunners(ran, {
      parsing: async () => {
        ran.push("parsing");
        // Another worker takes the job while this one is mid-stage.
        await expireHeartbeat(jobId);
        await claimJob(db, "new");
      },
    });
    expect(await runJob(db, lease!, runners, silentLogger)).toBe("lease_lost");
    expect(ran).toEqual(["downloading", "parsing"]);
    const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId));
    expect(snap?.lastCompletedStage).toBe("downloading"); // parsing was never recorded
    expect(snap?.status).not.toBe("ready");
  });
});

describe("runJob", () => {
  it("runs every stage in order and marks the snapshot ready", async () => {
    const { snapshotId } = await enqueueSnapshot(db, sampleInput());
    const ran: string[] = [];
    expect(await runJob(db, (await claimJob(db, "w"))!, recordingRunners(ran), silentLogger)).toBe("ready");
    expect(ran).toEqual(["downloading", "parsing", "embedding", "analyzing"]);
    const status = await getSnapshotStatus(db, snapshotId);
    expect(status).toMatchObject({ status: "ready", lastCompletedStage: "analyzing", isFake: true, job: { status: "done" } });
    expect(status?.readyAt).not.toBeNull();
  });

  it("resumes from last_completed_stage after a failure instead of starting over", async () => {
    const { jobId, snapshotId } = await enqueueSnapshot(db, sampleInput());
    const ran: string[] = [];
    let failOnce = true;
    const runners = recordingRunners(ran, {
      embedding: async () => {
        ran.push("embedding");
        if (failOnce) {
          failOnce = false;
          throw new Error("transient");
        }
      },
    });

    expect(await runJob(db, (await claimJob(db, "w"))!, runners, silentLogger)).toBe("retry");
    const [job] = await db.select().from(indexJobs).where(eq(indexJobs.id, jobId));
    expect(job).toMatchObject({ status: "queued", errorCode: "STAGE_FAILED" });
    expect(job!.runAfter.getTime()).toBeGreaterThan(Date.now()); // backoff

    await db.update(indexJobs).set({ runAfter: sql`now()` }).where(eq(indexJobs.id, jobId));
    expect(await runJob(db, (await claimJob(db, "w"))!, runners, silentLogger)).toBe("ready");
    // downloading/parsing ran once; embedding ran twice (failed + resumed).
    expect(ran).toEqual(["downloading", "parsing", "embedding", "embedding", "analyzing"]);
    expect((await getSnapshotStatus(db, snapshotId))?.status).toBe("ready");
  });

  it("fails permanently after 3 attempts", async () => {
    const { jobId, snapshotId } = await enqueueSnapshot(db, sampleInput());
    const runners = recordingRunners([], {
      downloading: async () => {
        throw new Error("always");
      },
    });
    const outcomes = [];
    for (let i = 0; i < 3; i++) {
      await db.update(indexJobs).set({ runAfter: sql`now()` }).where(eq(indexJobs.id, jobId));
      outcomes.push(await runJob(db, (await claimJob(db, "w"))!, runners, silentLogger));
    }
    expect(outcomes).toEqual(["retry", "retry", "failed"]);
    expect(await claimJob(db, "w")).toBeNull();
    expect(await getSnapshotStatus(db, snapshotId)).toMatchObject({ status: "failed", errorCode: "STAGE_FAILED" });
  });

  it("fails a job that a crashing worker re-claimed too many times", async () => {
    const { jobId, snapshotId } = await enqueueSnapshot(db, sampleInput());
    let lease = await claimJob(db, "w");
    for (let i = 0; i < 3; i++) {
      await expireHeartbeat(jobId); // simulate a crash: heartbeat stops
      lease = await claimJob(db, "w");
    }
    expect(lease?.attempts).toBe(4);
    expect(await runJob(db, lease!, recordingRunners([]), silentLogger)).toBe("failed");
    expect((await getSnapshotStatus(db, snapshotId))?.errorCode).toBe("MAX_ATTEMPTS");
  });
});
