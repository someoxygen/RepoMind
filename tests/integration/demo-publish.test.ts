import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { runMigrations } from "@/infrastructure/db/migrate";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { silentLogger } from "@/infrastructure/logger";
import { getSavedAnswers } from "@/modules/answer";
import { type StageDeps, claimJob, enqueueSnapshot, getSnapshotStatus, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { PublishError, type SavedItem, type SavedSet, publishDemo } from "../../scripts/lib/demo-publish";
import { fixtureEntries } from "../../scripts/lib/fixture-repo";
import { buildTarGz } from "../../scripts/lib/tar";
import { openTestDb, resetDb } from "./helpers";
import { TEST_DATABASE_URL } from "./test-db";

/** Stage 6: pnpm demo:publish copies ready demo snapshots and approved saved answers from one database to another. */

const sourceHandle = openTestDb();
const source = sourceHandle.sql;
const TARGET_URL = (() => {
  const u = new URL(TEST_DATABASE_URL);
  u.pathname = "/repomind_publish_test";
  return u.toString();
})();
let target: postgres.Sql;

const SHA_A = "de5a0a0000000000000000000000000000000001";
const SHA_B = "de5a0b0000000000000000000000000000000002";
const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);

async function index(owner: string, name: string, sha: string, isDemo: boolean): Promise<string> {
  const repoSource = new FakeRepositorySource();
  repoSource.add({ owner, name, description: "fixture", licenseSpdx: "MIT", defaultBranch: "main", commitSha: sha }, await buildTarGz(fixtureEntries()));
  const deps: StageDeps = {
    db: sourceHandle.db,
    repositories: repoSource,
    embeddings,
    log: silentLogger,
    indexVersion: indexVersion(embeddings),
    embeddingBatchSize: 16,
    neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  };
  const { snapshotId } = await enqueueSnapshot(sourceHandle.db, { owner, name, isDemo, commitSha: sha, indexVersion: deps.indexVersion });
  const lease = await claimJob(sourceHandle.db, "publish-test");
  if (!lease) throw new Error("no job");
  expect(await runJob(sourceHandle.db, lease, realStageRunners(deps), silentLogger)).toBe("ready");
  return snapshotId;
}

async function recreateTarget() {
  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`DROP DATABASE IF EXISTS repomind_publish_test WITH (FORCE)`);
    await sql.unsafe(`CREATE DATABASE repomind_publish_test`);
  } finally {
    await sql.end();
  }
  await runMigrations(TARGET_URL);
}

let snapA = "";
let savedA: SavedSet;

async function savedFor(snapshotId: string, sha: string): Promise<SavedSet> {
  const [chunk] = await source<{ path: string; start_line: number; end_line: number }[]>`
    SELECT f.path, c.start_line, c.end_line FROM chunks c JOIN files f ON f.id = c.file_id WHERE c.snapshot_id = ${snapshotId} ORDER BY f.path, c.start_line LIMIT 1`;
  const item = (id: string, position: number): SavedItem => ({
    id,
    repo: "honojs/hono",
    sha: sha.slice(0, 12),
    position,
    question: { tr: `Soru ${id}`, en: `Question ${id}` },
    answer: { tr: `Yanıt [[c1]]`, en: `Answer [[c1]]` },
    citations: [{ id: "c1", path: chunk!.path, startLine: chunk!.start_line, endLine: chunk!.end_line, url: "https://github.com/honojs/hono/blob/x/y" }],
    origin: position === 1 ? "model" : "reviewed",
    model: position === 1 ? "gemini-3.5-flash-lite" : null,
    answeredAt: "2026-12-28T17:22:44.024Z",
  });
  return { items: [item("hono-one", 1), item("hono-two", 2), item("hono-draft", 3)], approved: new Set(["hono-one", "hono-two"]) };
}

const run = (opts: Partial<Parameters<typeof publishDemo>[0]> = {}) =>
  publishDemo({ source, target, sourceUrl: TEST_DATABASE_URL, targetUrl: TARGET_URL, saved: savedA, ...opts });

const counts = async (db: postgres.Sql) => {
  const [r] = await db<Record<string, number>[]>`
    SELECT (SELECT count(*)::int FROM repositories) AS repositories, (SELECT count(*)::int FROM snapshots) AS snapshots,
           (SELECT count(*)::int FROM files) AS files, (SELECT count(*)::int FROM chunks) AS chunks,
           (SELECT count(*)::int FROM file_dependencies) AS deps, (SELECT count(*)::int FROM modules) AS modules,
           (SELECT count(*)::int FROM module_files) AS module_files, (SELECT count(*)::int FROM demo_questions) AS answers`;
  return r!;
};
const snapshotCounts = async (db: postgres.Sql, id: string) => {
  const [r] = await db<Record<string, number>[]>`
    SELECT (SELECT count(*)::int FROM files WHERE snapshot_id = ${id}) AS files, (SELECT count(*)::int FROM chunks WHERE snapshot_id = ${id}) AS chunks,
           (SELECT count(*)::int FROM file_dependencies WHERE snapshot_id = ${id}) AS deps, (SELECT count(*)::int FROM modules WHERE snapshot_id = ${id}) AS modules,
           (SELECT count(*)::int FROM module_files mf JOIN modules m ON m.id = mf.module_id WHERE m.snapshot_id = ${id}) AS module_files`;
  return r!;
};

beforeAll(async () => {
  await resetDb(sourceHandle);
  await recreateTarget();
  target = postgres(TARGET_URL, { max: 2, prepare: false, onnotice: () => {} });
  snapA = await index("honojs", "hono", SHA_A, true);
  // Not a demo repository: never published.
  await index("acme", "widget", SHA_A, false);
  savedA = await savedFor(snapA, SHA_A);
}, 120_000);

afterAll(async () => {
  await target?.end({ timeout: 5 });
  await sourceHandle.close();
});

describe("demo:publish", () => {
  it("refuses to publish a database onto itself", async () => {
    await expect(run({ targetUrl: TEST_DATABASE_URL })).rejects.toThrow(/same database/);
  });

  it("is a dry run by default: plans the copy, writes nothing", async () => {
    const before = await counts(target);
    const { plan, written } = await run();
    expect(written).toBe(false);
    expect(plan.snapshots).toHaveLength(1);
    const [s] = plan.snapshots;
    expect(s).toMatchObject({ repo: "honojs/hono", action: "insert", sourceSnapshotId: snapA, targetSnapshotId: null, changed: ["content", "analysis", "answers"] });
    expect(s!.rows.answers).toBe(2);
    expect(s!.estimatedBytes).toBeGreaterThan(0);
    expect(plan.unapproved).toEqual(["hono-draft"]);
    expect(plan.estimatedBytesAfter).toBe(plan.targetBytesBefore + s!.estimatedBytes);
    expect(await counts(target)).toEqual(before);
  });

  it("copies the demo snapshot with every row, vector and saved answer, under the same ids", async () => {
    const { written } = await run({ confirm: true });
    expect(written).toBe(true);
    expect(await snapshotCounts(target, snapA)).toEqual(await snapshotCounts(source, snapA));
    const [repo] = await target<{ owner: string; name: string; is_demo: boolean }[]>`SELECT owner, name, is_demo FROM repositories`;
    expect(repo).toEqual({ owner: "honojs", name: "hono", is_demo: true });
    expect((await counts(target)).repositories).toBe(1);

    const sum = (db: postgres.Sql) => db<{ v: string; t: string; ids: string }[]>`
      SELECT md5(string_agg(embedding::text, ',' ORDER BY id)) AS v, md5(string_agg(search_tsv::text, ',' ORDER BY id)) AS t, md5(string_agg(id::text, ',' ORDER BY id)) AS ids
        FROM chunks WHERE snapshot_id = ${snapA}`;
    expect((await sum(target))[0]).toEqual((await sum(source))[0]);

    const targetDb = createDb(TARGET_URL, { max: 1 });
    try {
      const status = await getSnapshotStatus(targetDb.db, snapA);
      expect(status).toMatchObject({ status: "ready", repository: { owner: "honojs", name: "hono", isDemo: true } });
      const saved = await getSavedAnswers(targetDb.db, snapA);
      expect(saved.items.map((i) => [i.question.en, i.origin, i.model])).toEqual([
        ["Question hono-one", "model", "gemini-3.5-flash-lite"],
        ["Question hono-two", "reviewed", null],
      ]);
      expect(saved.items[0]!.citations[0]).toMatchObject({ id: "c1", path: savedA.items[0]!.citations[0]!.path });
    } finally {
      await targetDb.close();
    }
  });

  it("changes nothing on a second run", async () => {
    const before = await counts(target);
    const [ids] = await target<{ ids: string }[]>`SELECT md5(string_agg(id::text, ',' ORDER BY id)) AS ids FROM demo_questions`;
    const { plan, written } = await run({ confirm: true });
    expect(written).toBe(true);
    expect(plan.snapshots.map((s) => [s.action, s.changed, s.estimatedBytes])).toEqual([["unchanged", [], 0]]);
    expect(await counts(target)).toEqual(before);
    const [after] = await target<{ ids: string }[]>`SELECT md5(string_agg(id::text, ',' ORDER BY id)) AS ids FROM demo_questions`;
    expect(after).toEqual(ids);
  });

  it("rewrites only the analysis when only the analysis changed (chunks and vectors stay)", async () => {
    await source`UPDATE snapshots SET summary = ${JSON.stringify({ tr: "Yeni özet", en: "New summary" })}::text::jsonb WHERE id = ${snapA}`;
    await source`UPDATE modules SET name = ${JSON.stringify({ tr: "Çekirdek", en: "Core" })}::text::jsonb WHERE snapshot_id = ${snapA} AND slug = (SELECT min(slug) FROM modules WHERE snapshot_id = ${snapA})`;
    const [chunkIds] = await target<{ ids: string }[]>`SELECT md5(string_agg(id::text, ',' ORDER BY id)) AS ids FROM chunks`;
    const { plan } = await run({ confirm: true });
    expect(plan.snapshots[0]).toMatchObject({ action: "update", changed: ["analysis"], estimatedBytes: 0 });
    const [snap] = await target<{ summary: { en: string } }[]>`SELECT summary FROM snapshots WHERE id = ${snapA}`;
    expect(snap!.summary.en).toBe("New summary");
    expect(await snapshotCounts(target, snapA)).toEqual(await snapshotCounts(source, snapA));
    expect((await target<{ ids: string }[]>`SELECT md5(string_agg(id::text, ',' ORDER BY id)) AS ids FROM chunks`)[0]).toEqual(chunkIds);
    expect((await run()).plan.snapshots[0]!.action).toBe("unchanged");
  });

  it("rewrites only the saved answers when only they changed", async () => {
    savedA.items[1]!.answer = { tr: "Düzeltilmiş yanıt [[c1]]", en: "Fixed answer [[c1]]" };
    const { plan } = await run({ confirm: true });
    expect(plan.snapshots[0]).toMatchObject({ action: "update", changed: ["answers"] });
    const rows = await target<{ saved_answer: { en: string } }[]>`SELECT saved_answer FROM demo_questions ORDER BY position`;
    expect(rows.map((r) => r.saved_answer.en)).toEqual(["Answer [[c1]]", "Fixed answer [[c1]]"]);
    expect((await run()).plan.snapshots[0]!.action).toBe("unchanged");
  });

  it("stops before writing when the estimated size is over the limit", async () => {
    savedA.items[0]!.answer = { tr: "Yazılmamalı [[c1]]", en: "Must not be written [[c1]]" };
    await expect(run({ confirm: true, maxBytes: 1024 })).rejects.toThrow(/over the .* limit; nothing written/);
    const rows = await target<{ saved_answer: { en: string } }[]>`SELECT saved_answer FROM demo_questions ORDER BY position`;
    expect(rows[0]!.saved_answer.en).toBe("Answer [[c1]]");
    savedA.items[0]!.answer = { tr: "Yanıt [[c1]]", en: "Answer [[c1]]" };
  });

  it("stops when the target schema differs from the source", async () => {
    await target`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('not-a-real-migration', 9999999999999)`;
    try {
      await expect(run()).rejects.toThrow(/schema mismatch/);
    } finally {
      await target`DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'not-a-real-migration'`;
    }
  });

  it("checks saved answers against the snapshot before writing", async () => {
    const wrongLines: SavedSet = { ...savedA, items: savedA.items.map((i, n) => (n === 0 ? { ...i, citations: [{ ...i.citations[0]!, endLine: 99_999 }] } : i)) };
    await expect(run({ saved: wrongLines, confirm: true })).rejects.toThrow(/hono-one: citation c1 .* is not a chunk/);
    const otherCommit: SavedSet = { ...savedA, items: savedA.items.map((i) => ({ ...i, sha: "0123456789ab" })) };
    await expect(run({ saved: otherCommit })).rejects.toThrow(/written for 0123456789ab/);
    await expect(run({ saved: { ...savedA, items: [{ ...savedA.items[0]!, repo: "scrapy/scrapy" }] } })).rejects.toThrow(/scrapy\/scrapy has no ready demo snapshot/);
  });

  it("publishes a newer snapshot next to the old one, and deletes the old one only with --prune", async () => {
    const snapB = await index("honojs", "hono", SHA_B, true);
    savedA = await savedFor(snapB, SHA_B);
    const first = await run({ confirm: true });
    expect(first.plan.snapshots[0]).toMatchObject({ action: "insert", sourceSnapshotId: snapB });
    expect(first.plan.pruneCandidates.map((p) => p.snapshotId)).toEqual([snapA]);
    expect(first.pruned).toBe(0);
    expect((await target`SELECT 1 FROM snapshots WHERE id = ${snapA}`).length).toBe(1);

    const dry = await run({ prune: true });
    expect(dry.pruned).toBe(0);
    expect((await target`SELECT 1 FROM snapshots WHERE id = ${snapA}`).length).toBe(1);

    const pruned = await run({ prune: true, confirm: true });
    expect(pruned.pruned).toBe(1);
    expect((await target`SELECT 1 FROM snapshots WHERE id = ${snapA}`).length).toBe(0);
    expect((await target`SELECT 1 FROM demo_questions WHERE snapshot_id = ${snapA}`).length).toBe(0);
    expect(await snapshotCounts(target, snapB)).toEqual(await snapshotCounts(source, snapB));
    // The source is never written.
    expect((await source`SELECT 1 FROM snapshots WHERE id = ${snapA}`).length).toBe(1);
    expect((await source`SELECT 1 FROM demo_questions`).length).toBe(0);
  }, 60_000);

  it("is a typed PublishError for every stop", async () => {
    await expect(run({ targetUrl: TEST_DATABASE_URL })).rejects.toBeInstanceOf(PublishError);
  });
});
