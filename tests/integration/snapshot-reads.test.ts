import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryCache } from "@/infrastructure/cache";
import { EMBEDDING_DIMENSIONS, createDb } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { silentLogger } from "@/infrastructure/logger";
import { type StageDeps, claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { createSnapshotReads, demoSnapshotIds, warmDemoSnapshots } from "@/modules/reads";
import { fixtureEntries } from "../../scripts/lib/fixture-repo";
import { buildTarGz } from "../../scripts/lib/tar";
import { openTestDb, resetDb } from "./helpers";

/** Stage 6: demo pages are served from memory once cached, with no database round trip. */

const handle = openTestDb();
const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
let ready = "";
let queued = "";
let filePath = "";
let otherPath = "";

beforeAll(async () => {
  await resetDb(handle);
  const source = new FakeRepositorySource();
  source.add({ owner: "honojs", name: "hono", description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: "ca5e000000000000000000000000000000000001" }, await buildTarGz(fixtureEntries()));
  const deps: StageDeps = {
    db: handle.db, repositories: source, embeddings, log: silentLogger, indexVersion: indexVersion(embeddings), embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  };
  ({ snapshotId: ready } = await enqueueSnapshot(handle.db, { owner: "honojs", name: "hono", isDemo: true, commitSha: "ca5e000000000000000000000000000000000001", indexVersion: deps.indexVersion }));
  const lease = await claimJob(handle.db, "reads-test");
  expect(await runJob(handle.db, lease!, realStageRunners(deps), silentLogger)).toBe("ready");
  ({ snapshotId: queued } = await enqueueSnapshot(handle.db, { owner: "acme", name: "queued", commitSha: "ca5e000000000000000000000000000000000002", indexVersion: deps.indexVersion }));
  const files = await handle.sql<{ path: string }[]>`SELECT path FROM files WHERE snapshot_id = ${ready} ORDER BY path`;
  filePath = files[0]!.path;
  otherPath = files[1]!.path;
}, 120_000);

afterAll(() => handle.close());

describe("snapshot reads with a cache", () => {
  it("serves the demo pages' data with the database gone, once warmed", async () => {
    const own = openTestDb();
    const cache = new MemoryCache({ maxEntries: 100, maxBytes: 8 << 20, freshMs: 60_000 });
    const reads = createSnapshotReads(own.db, cache);
    expect(await demoSnapshotIds(own.db)).toEqual([ready]);
    expect(await warmDemoSnapshots(own.db, reads)).toEqual({ snapshots: 1 });
    const file = await reads.file(ready, filePath);
    const before = { status: await reads.status(ready), summary: await reads.summary(ready), architecture: await reads.architecture(ready), answers: await reads.savedAnswers(ready), file };
    expect(before.status?.status).toBe("ready");
    expect(before.file?.path).toBe(filePath);

    await own.close();
    const loads = cache.stats().loads;
    expect({ status: await reads.status(ready), summary: await reads.summary(ready), architecture: await reads.architecture(ready), answers: await reads.savedAnswers(ready), file: await reads.file(ready, filePath) }).toEqual(before);
    expect(cache.stats().loads).toBe(loads);
    // Not cached yet: the closed pool really is gone.
    await expect(reads.file(ready, otherPath)).rejects.toThrow();
  });

  it("does not cache snapshots that are missing or not ready, nor missing files", async () => {
    const cache = new MemoryCache({ maxEntries: 100, maxBytes: 8 << 20, freshMs: 60_000 });
    const reads = createSnapshotReads(handle.db, cache);
    expect((await reads.status(queued))?.status).toBe("queued");
    expect(await reads.status(randomUUID())).toBeNull();
    expect(cache.stats().entries).toBe(0);
    await reads.summary(queued);
    expect(cache.stats().entries).toBe(0);
    expect(await reads.file(ready, "no/such/file.ts")).toBeNull();
    // Only the ready snapshot's status was stored.
    expect(cache.stats().entries).toBe(1);
  });

  it("goes to the database every time without a cache (local development)", async () => {
    const reads = createSnapshotReads(handle.db, null);
    expect((await reads.status(ready))?.status).toBe("ready");
    expect((await reads.file(ready, filePath))?.path).toBe(filePath);
  });
});

describe("read retry against a real Drizzle error", () => {
  it("retries a refused connection twice, then fails", async () => {
    const dead = createDb("postgres://repomind:repomind@127.0.0.1:1/repomind_test", { max: 1, connectTimeoutSec: 2 });
    const reads = createSnapshotReads(dead.db, null);
    const started = Date.now();
    await expect(reads.status(ready)).rejects.toThrow();
    // Three attempts with 0.5 s and 2 s between them.
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_400);
    await dead.close();
  }, 20_000);
});
