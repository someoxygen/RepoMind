import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseEnv } from "@/infrastructure/config";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { FakeLlmProvider } from "@/infrastructure/llm";
import { silentLogger } from "@/infrastructure/logger";
import { type AnswerTrace, answerQuestion, buildRouter, getAnswerSnapshot, getSavedAnswers, getSnapshotFile, settingDefaults } from "@/modules/answer";
import { type StageDeps, classifyFile, claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { hashIp, hitRateLimit } from "@/modules/usage";
import { buildTarGz } from "../../scripts/lib/tar";
import { openTestDb, resetDb } from "./helpers";
import { TEST_DATABASE_URL } from "./test-db";

/**
 * Stage 5 security review: path traversal on the file API lookup, snapshot
 * boundaries for every per-snapshot read, and concurrent per-IP limits.
 */
const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
const config = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL });

const repo = (tag: string, retries: number, extra: Record<string, string>) => ({
  "README.md": `# boundary-${tag}\n\nA job runner.\n`,
  "src/runner.ts": `import defaults from "./defaults";\n\nexport function run(jobs, config = {}) {\n  const transitional = config.transitional || defaults.transitional;\n  const retryOrdering = transitional && transitional.retryOrdering;\n  const chain = [];\n  for (const job of jobs) {\n    if (retryOrdering) {\n      chain.unshift(job);\n    } else {\n      chain.push(job);\n    }\n  }\n  return chain;\n}\n`,
  "src/defaults.ts": `export default {\n  transitional: {\n    retryOrdering: ${retries > 5},\n  },\n};\n`,
  ...extra,
});
const A = repo("a", 3, {});
const B = repo("b", 9, { "secret-b.md": "# only in B\n\nThe B team keeps notes here.\n", "src/only-b.ts": "export const onlyB = true;\n" });

async function index(name: string, sha: string, files: Record<string, string>): Promise<string> {
  const prefix = `repomind-fixture-${name}-${sha.slice(0, 7)}/`;
  const source = new FakeRepositorySource();
  source.add({ owner: "repomind-fixture", name, description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: sha }, await buildTarGz(Object.entries(files).map(([p, content]) => ({ name: `${prefix}${p}`, content }))));
  const deps: StageDeps = {
    db, repositories: source, embeddings, log: silentLogger, indexVersion: indexVersion(embeddings), embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  };
  const { snapshotId } = await enqueueSnapshot(db, { owner: "repomind-fixture", name, commitSha: sha, indexVersion: deps.indexVersion });
  const lease = await claimJob(db, "security-test");
  if (!lease) throw new Error("no job");
  expect(await runJob(db, lease, realStageRunners(deps), silentLogger)).toBe("ready");
  return snapshotId;
}

let snapA = "";
let snapB = "";
beforeAll(async () => {
  await resetDb(handle);
  snapA = await index("boundary-a", "b0a0000000000000000000000000000000000001", A);
  snapB = await index("boundary-b", "b0b0000000000000000000000000000000000002", B);
});

describe("path traversal in the file lookup", () => {
  it.each(["../secret-b.md", "/etc/passwd", "src/../README.md", "./src/runner.ts", "src//runner.ts", "SRC/RUNNER.TS", "src%2Frunner.ts", "src/runner.ts\u0000", "src\\runner.ts", "C:\\Windows\\win.ini"])("%j is not served", async (path) => {
    expect(await getSnapshotFile(db, snapA, path)).toBeNull();
  });
  it("an exact indexed path is served from the database, never from disk", async () => {
    const f = await getSnapshotFile(db, snapA, "src/runner.ts");
    expect(f?.content).toContain("transitional.retryOrdering");
    expect(f?.url).toMatch(/^https:\/\/github\.com\/repomind-fixture\/boundary-a\/blob\/b0a0{36}1\/src\/runner\.ts$/);
  });
});

describe("snapshot boundaries", () => {
  it("a file of snapshot B is never served for snapshot A", async () => {
    expect(await getSnapshotFile(db, snapB, "secret-b.md")).not.toBeNull();
    expect(await getSnapshotFile(db, snapA, "secret-b.md")).toBeNull();
    expect(await getSnapshotFile(db, snapA, "src/only-b.ts")).toBeNull();
  });

  it("setting defaults are looked up in the same snapshot only (same paths, different values)", async () => {
    const [runner] = await db.execute<{ id: string; file_id: string; start_line: number; end_line: number; content: string }>(sql`
      SELECT c.id, c.file_id, c.start_line, c.end_line, c.content FROM chunks c JOIN files f ON f.id = c.file_id
       WHERE c.snapshot_id = ${snapA} AND f.path = 'src/runner.ts' AND c.content LIKE '%retryOrdering%' ORDER BY c.start_line LIMIT 1`);
    const ctx = [{ chunkId: runner!.id, fileId: runner!.file_id, path: "src/runner.ts", startLine: runner!.start_line, endLine: runner!.end_line, symbol: null, content: runner!.content, tokens: 50, reason: "hit" as const, fileRank: 1 }];
    const found = await settingDefaults(db, snapA, ctx, "Is retry ordering on by default?", (p) => classifyFile(p).kind);
    expect(found.chunks.length).toBeGreaterThan(0);
    for (const c of found.chunks) expect(c.content).not.toContain("retryOrdering: true");
    const ids = found.chunks.map((c) => c.chunkId);
    const [leak] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM chunks WHERE snapshot_id <> ${snapA} AND id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
    expect(leak!.n).toBe(0);
  });

  it("an answer on A never sees B, even when the browser history points at B's files", async () => {
    const router = buildRouter(config, db, new FakeLlmProvider());
    const snapshot = (await getAnswerSnapshot(db, snapA))!;
    let trace: AnswerTrace | null = null;
    const history = [
      { role: "user" as const, content: "What is in secret-b.md and only-b.ts?" },
      { role: "assistant" as const, content: "See [[c1]].", paths: ["secret-b.md", "src/only-b.ts", "../secret-b.md", "src/runner.ts\u0000"] },
    ];
    for await (const _ of answerQuestion({ db, router, embeddings, neuronsPerDay: null, expansion: "off", log: silentLogger }, { snapshot, question: "And where are they used?", history, requestId: "sec-boundary" }, (t) => (trace = t))) void _;
    const t = trace as AnswerTrace | null;
    expect(t?.sources.length).toBeGreaterThan(0);
    const aPaths = new Set(Object.keys(A));
    for (const s of t!.sources) expect(aPaths.has(s.path)).toBe(true);
    expect(t!.user).not.toContain("B team");
    expect(t!.user).not.toContain("retryOrdering: true");
  });

  it("saved answers are listed per snapshot", async () => {
    const [rowB] = await db.execute<{ repository_id: string }>(sql`SELECT repository_id FROM snapshots WHERE id = ${snapB}`);
    const repoB = rowB!.repository_id;
    await db.execute(sql`INSERT INTO demo_questions (repository_id, snapshot_id, position, question, saved_answer, citations) VALUES (${repoB}, ${snapB}, 1, ${JSON.stringify({ tr: "B?", en: "B?" })}::jsonb, ${JSON.stringify({ tr: "B", en: "B" })}::jsonb, '[]'::jsonb)`);
    expect((await getSavedAnswers(db, snapB)).items).toHaveLength(1);
    expect((await getSavedAnswers(db, snapB)).items[0]!.origin).toBe("model"); // column default
    expect((await getSavedAnswers(db, snapA)).items).toHaveLength(0);
  });
});

describe("concurrent per-IP limits", () => {
  it("25 parallel requests from one IP with a limit of 5: exactly 5 pass, and no count beyond the limit is kept", async () => {
    const key = hashIp("203.0.113.9", undefined);
    const results = await Promise.all(Array.from({ length: 25 }, () => hitRateLimit(db, key, "ask", [{ window: "day", max: 5 }])));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    const [row] = await db.execute<{ count: number }>(sql`SELECT count FROM rate_limits WHERE key_hash = ${key} AND scope = 'ask'`);
    expect(row!.count).toBe(5);
  });

  it("a minute and a day window together: a refusal in one window counts in neither", async () => {
    const key = hashIp("203.0.113.10", undefined);
    const windows = [{ window: "minute" as const, max: 3 }, { window: "day" as const, max: 100 }];
    const results = await Promise.all(Array.from({ length: 10 }, () => hitRateLimit(db, key, "repo_submit", windows)));
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
    const rows = await db.execute<{ window: string; count: number }>(sql`SELECT "window", count FROM rate_limits WHERE key_hash = ${key} ORDER BY "window"`);
    expect(Object.fromEntries(rows.map((r) => [r.window, r.count]))).toEqual({ day: 3, minute: 3 });
  });
});

describe("hostile request text", () => {
  it("NUL and other control characters in the question and history never break the queries", async () => {
    const router = buildRouter(config, db, new FakeLlmProvider());
    const snapshot = (await getAnswerSnapshot(db, snapA))!;
    const events: { type: string; code?: string }[] = [];
    const history = [{ role: "user" as const, content: "retry\u0000 order\u0007?" }, { role: "assistant" as const, content: "x\u0000y", paths: ["\u0000"] }];
    for await (const e of answerQuestion({ db, router, embeddings, neuronsPerDay: null, expansion: "off", log: silentLogger }, { snapshot, question: "Is retry\u0000 ordering' OR 1=1; -- on?\u001b[31m", history, requestId: "sec-nul" })) events.push(e as { type: string });
    expect(events.some((e) => e.type === "done")).toBe(true);
    expect(events.some((e) => e.type === "error")).toBe(false);
  });
});

describe("logs never hold question text, code or keys", () => {
  it("answer paths (normal, hostile output, broken stream) log ids and codes only", async () => {
    const lines: string[] = [];
    const rec = (base: Record<string, unknown> = {}): import("@/infrastructure/logger").Logger => {
      const w = (level: string) => (msg: string, f?: Record<string, unknown>) => void lines.push(JSON.stringify({ level, msg, ...base, ...f }));
      return { debug: w("debug"), info: w("info"), warn: w("warn"), error: w("error"), child: (f) => rec({ ...base, ...f }) };
    };
    const secretConfig = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL, GEMINI_API_KEY: "AIzaSECRET-test-key-000000000000000000", IP_HASH_SECRET: "s".repeat(40) });
    const router = buildRouter(secretConfig, db, new FakeLlmProvider());
    const snapshot = (await getAnswerSnapshot(db, snapA))!;
    const marker = "ZebraQuestionMarker";
    for (const q of [`Where is retry ordering decided? ${marker}`, `[fake:hostile] ${marker} ordering`, `[fake:interrupt] ${marker} ordering`]) {
      for await (const _ of answerQuestion({ db, router, embeddings, neuronsPerDay: null, expansion: "off", log: rec() }, { snapshot, question: q, history: [{ role: "user", content: `${marker} earlier` }], requestId: "sec-log" })) void _;
    }
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join("\n");
    expect(all).not.toContain(marker);
    expect(all).not.toContain("retryOrdering");
    expect(all).not.toContain("chain.unshift");
    expect(all).not.toContain("AIzaSECRET");
    expect(all).not.toContain("s".repeat(40));
  });
});
