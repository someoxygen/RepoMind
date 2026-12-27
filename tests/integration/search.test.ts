import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS, files, queryEmbeddings, snapshots, usageEvents } from "@/infrastructure/db";
import { type EmbeddingProvider, FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { createLogger, silentLogger } from "@/infrastructure/logger";
import { FILE_CLASS_VERSION, type StageDeps, classifyFile, claimJob, classifySnapshotFiles, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { DEFAULT_CONTEXT, SEARCH_MODES, embedQuery, queryEmbeddingKey, searchSnapshot } from "@/modules/search";
import { FIXTURE_NAME, FIXTURE_OWNER, fixtureEntries } from "../../scripts/lib/fixture-repo";
import { buildTarGz } from "../../scripts/lib/tar";
import { openTestDb, resetDb } from "./helpers";

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());

class CountingEmbeddings implements EmbeddingProvider {
  readonly model = "fake-hash-embedding";
  readonly dimensions = EMBEDDING_DIMENSIONS;
  calls = 0;
  texts: string[] = [];
  private inner = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
  constructor(readonly id = "fake") {}
  async embed(texts: string[], kind: "document" | "query") {
    this.calls++;
    this.texts.push(...texts);
    return this.inner.embed(texts, kind);
  }
}

// The Stage 2 fixture (it has docs/guide.md) plus two translations of that page and a second test file.
const base = fixtureEntries();
const prefix = base[0]!.name;
const entries = [
  ...base,
  { name: `${prefix}docs/zh/guide.md`, content: "# 指南\n\n使用 `main()` 解析配置并启动服务器。\n" },
  { name: `${prefix}docs/tr/guide.md`, content: "# Kılavuz\n\nYapılandırmayı ayrıştırıp sunucuyu başlatmak için `main()` kullanın.\n" },
  { name: `${prefix}tests/config.test.ts`, content: `import { parseConfig } from "../src/core/config";\n\ntest("parseConfig trims the name", () => {\n  expect(parseConfig(" x ").name).toBe("x");\n});\n` },
];

const SHA_A = "5ea7c4000000000000000000000000000000000a";
const SHA_B = "5ea7c4000000000000000000000000000000000b";
const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
let snapA = "";
let snapB = "";

async function indexArchive(sha: string): Promise<string> {
  const archive = await buildTarGz(entries);
  const source = new FakeRepositorySource();
  source.add({ owner: FIXTURE_OWNER, name: FIXTURE_NAME, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: sha }, archive);
  const deps: StageDeps = {
    db,
    repositories: source,
    embeddings,
    log: silentLogger,
    indexVersion: indexVersion(embeddings),
    embeddingBatchSize: 16,
    neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  };
  const { snapshotId } = await enqueueSnapshot(db, { owner: FIXTURE_OWNER, name: FIXTURE_NAME, commitSha: sha, indexVersion: deps.indexVersion });
  const lease = await claimJob(db, "search-test");
  if (!lease) throw new Error("no job");
  expect(await runJob(db, lease, realStageRunners(deps), process.env.DEBUG_PIPELINE ? createLogger("debug", {}) : silentLogger)).toBe("ready");
  return snapshotId;
}

const queryVector = async (text: string) => (await embeddings.embed([text], "query")).vectors[0]!;
const idsOf = async (table: "files" | "chunks", snapshotId: string) =>
  new Set((await db.execute<{ id: string }>(sql`SELECT id FROM ${sql.identifier(table)} WHERE snapshot_id = ${snapshotId}`)).map((r) => r.id));

beforeAll(async () => {
  await resetDb(handle);
  // Same content at two commits: identical text in two snapshots, so a leak would be visible.
  snapA = await indexArchive(SHA_A);
  snapB = await indexArchive(SHA_B);
});

describe("search stays inside one snapshot", () => {
  it("returns files, context chunks and import neighbours of the requested snapshot only, in every mode", async () => {
    const q = "How does main parse the configuration and create the HTTP server with the router?";
    const vector = await queryVector(q);
    for (const snapshotId of [snapA, snapB]) {
      const fileIds = await idsOf("files", snapshotId);
      const chunkIds = await idsOf("chunks", snapshotId);
      for (const mode of SEARCH_MODES) {
        const r = await searchSnapshot(db, snapshotId, { text: q, vector }, { mode, limit: 100 });
        expect(r.files.length).toBeGreaterThan(0);
        for (const f of r.files) expect(fileIds.has(f.fileId)).toBe(true);
        for (const c of r.context) {
          expect(chunkIds.has(c.chunkId)).toBe(true);
          expect(fileIds.has(c.fileId)).toBe(true);
        }
      }
    }
  });
});

describe("full-text search", () => {
  it("answers a 40+ word natural-language question in English and Turkish (OR, never AND)", async () => {
    const en =
      "I am new to this repository and I would like to understand, step by step and in plain words, where exactly the raw configuration string is parsed, how the resulting name is trimmed, and which function reads the environment before the server is finally created and started for the users";
    const tr =
      "Bu depoda yeniyim ve adım adım, sade bir dille anlamak istiyorum: ham yapılandırma metni tam olarak nerede ayrıştırılıyor (parseConfig), ortaya çıkan ad nasıl kırpılıyor ve sunucu kullanıcılar için en sonunda oluşturulup başlatılmadan önce ortamı hangi fonksiyon okuyor, bunu bilmek istiyorum";
    expect(en.split(/\s+/).length).toBeGreaterThanOrEqual(40);
    expect(tr.split(/\s+/).length).toBeGreaterThanOrEqual(40);
    for (const text of [en, tr]) {
      const r = await searchSnapshot(db, snapA, { text, vector: null }, { mode: "text", context: null, limit: 5 });
      expect(r.files.length).toBeGreaterThan(0);
      expect(r.files.map((f) => f.path)).toContain("src/core/config.ts");
    }
  });

  it("cannot be broken by tsquery syntax in the question", async () => {
    const nasty = "a & b | !c :* ( ) <-> 'quoted' \\ \"dq\" $1 ; DROP TABLE chunks; -- parse:* & config";
    const r = await searchSnapshot(db, snapA, { text: nasty, vector: null }, { mode: "text", context: null });
    expect(r.files.map((f) => f.path)).toContain("src/core/config.ts");
    const [n] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM chunks WHERE snapshot_id = ${snapA}`);
    expect(n!.n).toBeGreaterThan(0);
  });
});

describe("file kinds and translations", () => {
  it("collapses translations into one result: the query language, else the base page", async () => {
    const text = "guide main configuration server";
    const vector = await queryVector(text);
    const en = await searchSnapshot(db, snapA, { text, vector, lang: "en", intent: "docs" }, { mode: "hybrid", limit: 100, context: null });
    const guides = en.files.filter((f) => f.path.endsWith("guide.md"));
    expect(guides.map((g) => g.path)).toEqual(["docs/guide.md"]);
    expect(new Set(guides[0]!.translations)).toEqual(new Set(["docs/zh/guide.md", "docs/tr/guide.md"]));

    const tr = await searchSnapshot(db, snapA, { text, vector, lang: "tr", intent: "docs" }, { mode: "hybrid", limit: 100, context: null });
    expect(tr.files.filter((f) => f.path.endsWith("guide.md")).map((g) => g.path)).toEqual(["docs/tr/guide.md"]);

    const raw = await searchSnapshot(db, snapA, { text, vector, lang: "en" }, { mode: "hybrid", limit: 100, context: null, dedupe: false });
    expect(raw.files.filter((f) => f.path.endsWith("guide.md")).length).toBe(3);
  });

  it("code questions put source first but keep tests and docs in the results", async () => {
    const text = "How does parseConfig trim the configuration name?";
    const vector = await queryVector(text);
    const r = await searchSnapshot(db, snapA, { text, vector }, { mode: "hybrid_priority", limit: 100, context: null });
    expect(r.intent).toBe("code");
    const paths = r.files.map((f) => f.path);
    expect(paths[0]).toBe("src/core/config.ts");
    expect(paths).toContain("tests/config.test.ts"); // lowered, not removed
    expect(r.files.find((f) => f.path === "tests/config.test.ts")!.kind).toBe("test");
  });

  it("new snapshots are classified at download time", async () => {
    const [snap] = await db.select({ v: snapshots.fileClassVersion }).from(snapshots).where(eq(snapshots.id, snapA));
    expect(snap!.v).toBe(FILE_CLASS_VERSION);
    const rows = await db.select({ path: files.path, kind: files.kind, docGroup: files.docGroup, docLang: files.docLang }).from(files).where(eq(files.snapshotId, snapA));
    const by = new Map(rows.map((r) => [r.path, r]));
    expect(by.get("src/core/config.ts")).toMatchObject({ kind: "source", docGroup: null });
    expect(by.get("tests/config.test.ts")).toMatchObject({ kind: "test" });
    expect(by.get("tsconfig.json")).toMatchObject({ kind: "config" });
    expect(by.get("docs/zh/guide.md")).toMatchObject({ kind: "docs", docGroup: "docs/guide.md", docLang: "zh" });
    expect(by.get("docs/guide.md")).toMatchObject({ kind: "docs", docGroup: "docs/guide.md", docLang: null });
  });

  it("backfilling the classification of an existing snapshot never touches chunks or vectors", async () => {
    const checksum = async () =>
      (await db.execute<{ c: string; n: number }>(sql`
        SELECT md5(string_agg(id::text || ':' || embedding::text || ':' || embedding_input_hash, ',' ORDER BY id)) AS c, count(*)::int AS n
          FROM chunks WHERE snapshot_id = ${snapB}`))[0]!;
    const before = await checksum();
    const fileIds = await idsOf("files", snapB);
    // Simulate a snapshot indexed before Stage 3A.
    await db.update(files).set({ kind: null, docGroup: null, docLang: null }).where(eq(files.snapshotId, snapB));
    await db.update(snapshots).set({ fileClassVersion: null }).where(eq(snapshots.id, snapB));

    const result = await classifySnapshotFiles(db);
    expect(result).toEqual([{ snapshotId: snapB, files: fileIds.size, changed: fileIds.size }]);
    expect(await checksum()).toEqual(before);
    expect(await idsOf("files", snapB)).toEqual(fileIds);
    const [unclassified] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM files WHERE snapshot_id = ${snapB} AND kind IS NULL`);
    expect(unclassified!.n).toBe(0);
    // Up to date now: a second run does nothing.
    expect(await classifySnapshotFiles(db)).toEqual([]);
  });
});

describe("context selection", () => {
  it("code questions: docs are capped (maxDocsFilesForCode) and the slots go to code; docs questions are not capped", async () => {
    const text = "How does main parse the config and start the server?";
    const vector = await queryVector(text);
    const docsIn = (ctx: { path: string }[]) => ctx.filter((c) => classifyFile(c.path).kind === "docs").length;
    const open = await searchSnapshot(db, snapA, { text, vector, intent: "code" }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, maxDocsFilesForCode: Infinity, budgetTokens: 100_000 } });
    expect(docsIn(open.context)).toBeGreaterThan(0);
    const capped = await searchSnapshot(db, snapA, { text, vector, intent: "code" }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, maxDocsFilesForCode: 0, budgetTokens: 100_000 } });
    expect(docsIn(capped.context)).toBe(0);
    expect(capped.context.length).toBeGreaterThan(0);
    // The ranked results still list the docs: only the model context is capped.
    expect(capped.files.some((r) => r.kind === "docs")).toBe(true);
    const docsQ = await searchSnapshot(db, snapA, { text, vector, intent: "docs" }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, maxDocsFilesForCode: 0, budgetTokens: 100_000 } });
    expect(docsIn(docsQ.context)).toBeGreaterThan(0);
  });

  it("a neighbour adds at most one chunk and never one longer than neighborMaxTokens", async () => {
    const text = "How does main parse the config and start the server?";
    const vector = await queryVector(text);
    const r = await searchSnapshot(db, snapA, { text, vector }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, maxFiles: 1, neighborsFromTop: 1, neighborMaxTokens: 1 } });
    expect(r.context.filter((c) => c.reason === "neighbor")).toEqual([]);
  });

  it("takes at most 3 chunks per file, stays inside the token budget and adds import neighbours", async () => {
    const text = "longCalculation total step loop";
    const vector = await queryVector(text);
    const r = await searchSnapshot(db, snapA, { text, vector }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, budgetTokens: 100_000 } });
    const perFile = new Map<string, number>();
    for (const c of r.context.filter((x) => x.reason === "hit")) perFile.set(c.path, (perFile.get(c.path) ?? 0) + 1);
    expect(perFile.get("src/core/long.ts")).toBe(3); // the long function has more than 3 chunks
    for (const n of perFile.values()) expect(n).toBeLessThanOrEqual(3);

    const small = await searchSnapshot(db, snapA, { text, vector }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, budgetTokens: 300 } });
    expect(small.contextTokens).toBeLessThanOrEqual(300);
    expect(small.context.length).toBeGreaterThan(0);
  });

  it("adds files imported by or importing the top hits, one chunk each", async () => {
    const text = "How does parseConfig trim the configuration name?";
    const vector = await queryVector(text);
    const r = await searchSnapshot(db, snapA, { text, vector }, { mode: "hybrid_priority", context: { ...DEFAULT_CONTEXT, maxFiles: 1, neighborsFromTop: 1 } });
    expect(r.files[0]!.path).toBe("src/core/config.ts");
    const neighbours = r.context.filter((c) => c.reason === "neighbor").map((c) => c.path);
    // config.ts imports ./env; src/index.ts and src/legacy/old.js import config.ts.
    expect(neighbours).toContain("src/core/env.ts");
    expect(neighbours.length).toBeLessThanOrEqual(DEFAULT_CONTEXT.neighbors);
    expect(new Set(neighbours).size).toBe(neighbours.length);
    for (const p of neighbours) expect(["src/core/env.ts", "src/index.ts", "src/legacy/old.js", "tests/config.test.ts"]).toContain(p);
  });
});

describe("query embedding cache", () => {
  it("embeds a query once and reuses the stored vector; the text is not stored", async () => {
    const provider = new CountingEmbeddings();
    const text = "How is the configuration parsed?";
    const first = await embedQuery({ db, embeddings: provider, neuronsPerDay: null }, text);
    const second = await embedQuery({ db, embeddings: provider, neuronsPerDay: null }, text);
    expect(provider.calls).toBe(1);
    expect([first.cached, second.cached]).toEqual([false, true]);
    expect(second.vector).toEqual(first.vector);
    const rows = await db.select().from(queryEmbeddings).where(eq(queryEmbeddings.key, queryEmbeddingKey(provider, text)));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.hits).toBe(1);
    expect(JSON.stringify(rows)).not.toContain("configuration");
    // Another model never reuses this vector.
    const other = new CountingEmbeddings("other");
    await embedQuery({ db, embeddings: other, neuronsPerDay: null }, text);
    expect(other.calls).toBe(1);
  });

  it("reserves neurons and records a usage event without the text for a real provider", async () => {
    const provider = new CountingEmbeddings("cloudflare");
    const text = "Where is the router defined?";
    await embedQuery({ db, embeddings: provider, neuronsPerDay: 1000, requestId: "t-cache" }, text);
    await embedQuery({ db, embeddings: provider, neuronsPerDay: 1000, requestId: "t-cache" }, text);
    const events = await db.select().from(usageEvents).where(eq(usageEvents.requestId, "t-cache"));
    expect(events).toHaveLength(1); // the cached call costs nothing
    expect(events[0]).toMatchObject({ operation: "embed_query", provider: "cloudflare", status: "ok", neurons: 1 });
    expect(JSON.stringify(events)).not.toContain("router");
  });
});
