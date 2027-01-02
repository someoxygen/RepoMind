import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryCache } from "@/infrastructure/cache";
import { EMBEDDING_DIMENSIONS, createDb } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { silentLogger } from "@/infrastructure/logger";
import { type StageDeps, claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { createSnapshotReads, demoCards, warmDemoSnapshots } from "@/modules/reads";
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
    expect(await warmDemoSnapshots(reads)).toEqual({ snapshots: 1 });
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

describe("demo cards of the home page", () => {
  const view = (cards: { owner: string; name: string; state: string; snapshotId: string | null }[]) => cards.map((c) => [`${c.owner}/${c.name}`, c.state, c.snapshotId]);
  const add = async (owner: string, name: string, n: number, status: string) => {
    const { snapshotId } = await enqueueSnapshot(handle.db, { owner, name, isDemo: true, commitSha: `de30${String(n).padStart(36, "0")}`, indexVersion: "v1|fake|1024|demo-cards" });
    await handle.sql`UPDATE snapshots SET status = ${status}::snapshot_status, ready_at = CASE WHEN ${status} = 'ready' THEN now() END WHERE id = ${snapshotId}`;
    return snapshotId;
  };

  it("reports ready, indexing, failed and missing; a newer unfinished snapshot never hides a ready one", async () => {
    const cache = new MemoryCache({ maxEntries: 100, maxBytes: 8 << 20, freshMs: 60_000 });
    const reads = createSnapshotReads(handle.db, cache);
    expect(view(await demoCards(reads))).toEqual([["honojs/hono", "ready", ready], ["scrapy/scrapy", "missing", null], ["axios/axios", "missing", null]]);
    await add("honojs", "hono", 1, "queued");
    await add("scrapy", "scrapy", 2, "embedding");
    await add("axios", "axios", 3, "failed");
    // Nothing was cached while a demo was missing, so the new states show at once.
    expect(view(await demoCards(reads))).toEqual([["honojs/hono", "ready", ready], ["scrapy/scrapy", "indexing", null], ["axios/axios", "failed", null]]);
    expect(cache.stats().entries).toBe(0);
  });

  it("come from memory once every demo is ready, also with the database gone", async () => {
    const scrapy = await add("scrapy", "scrapy", 4, "ready");
    const axios = await add("axios", "axios", 5, "ready");
    const own = openTestDb();
    const cache = new MemoryCache({ maxEntries: 100, maxBytes: 8 << 20, freshMs: 60_000 });
    const reads = createSnapshotReads(own.db, cache);
    await reads.demos();
    await own.close();
    expect(view(await demoCards(reads))).toEqual([["honojs/hono", "ready", ready], ["scrapy/scrapy", "ready", scrapy], ["axios/axios", "ready", axios]]);
    expect(cache.stats().loads).toBe(1);
  });

  it("are unknown, not missing, when the database fails or is too slow", async () => {
    const errors: unknown[] = [];
    const failing = { demos: () => Promise.reject(new Error("down")) };
    expect((await demoCards(failing, { onError: (e) => errors.push(e) })).map((c) => [c.state, c.snapshotId])).toEqual(Array(3).fill(["unknown", null]));
    const dead = createDb("postgres://repomind:repomind@127.0.0.1:1/repomind_test", { max: 1, connectTimeoutSec: 2 });
    const started = Date.now();
    expect((await demoCards(createSnapshotReads(dead.db, null), { timeoutMs: 300, onError: (e) => errors.push(e) })).map((c) => c.state)).toEqual(Array(3).fill("unknown"));
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(errors).toHaveLength(2);
    await dead.close();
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
