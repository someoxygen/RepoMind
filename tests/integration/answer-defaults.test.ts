import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseEnv } from "@/infrastructure/config";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource } from "@/infrastructure/github";
import { FakeLlmProvider } from "@/infrastructure/llm";
import { silentLogger } from "@/infrastructure/logger";
import { type AnswerPromptVersion, type AnswerTrace, answerQuestion, buildRouter, getAnswerSnapshot, settingDefaults } from "@/modules/answer";
import { type StageDeps, classifyFile, claimJob, enqueueSnapshot, indexVersion, realStageRunners, runJob } from "@/modules/indexing";
import { buildTarGz } from "../../scripts/lib/tar";
import { openTestDb, resetDb } from "./helpers";
import { TEST_DATABASE_URL } from "./test-db";

/**
 * answer.v3 (after Stage 4): the code branches on an option whose default is
 * set in another file, and a docs example sets the opposite value. The answer
 * context must get the defaults file (marked defines="..."); a docs example
 * never counts as the default.
 */
const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
const embeddings = new FakeEmbeddingProvider(EMBEDDING_DIMENSIONS);
const config = parseEnv({ APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL });
const SHA = "def4u175000000000000000000000000000000001";
const PREFIX = "repomind-fixture-defaults-repo-def4u1/";
const FILES: Record<string, string> = {
  "README.md": "# defaults-repo\n\nA tiny job runner. Retries run in order.\n",
  "lib/runner.js": [
    "import defaults from './defaults.js';",
    "",
    "export function runRetries(jobs, config = {}) {",
    "  const transitional = config.transitional || defaults.transitional;",
    "  const retryOrdering = transitional && transitional.retryOrdering;",
    "  const chain = [];",
    "  for (const job of jobs) {",
    "    if (retryOrdering) {",
    "      chain.unshift(job);",
    "    } else {",
    "      chain.push(job);",
    "    }",
    "  }",
    "  return chain.map((job) => job.retry());",
    "}",
  ].join("\n"),
  "lib/defaults.js": ["export default {", "  transitional: {", "    retryOrdering: true,", "  },", "};"].join("\n"),
  "docs/retries.md": ["# Retries", "", "Retries run in the order they were added:", "", "```js", "runRetries(jobs, { transitional: { retryOrdering: false } })", "```"].join("\n"),
};
let snapshotId = "";

beforeAll(async () => {
  await resetDb(handle);
  const source = new FakeRepositorySource();
  source.add({ owner: "repomind-fixture", name: "defaults-repo", description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: SHA }, await buildTarGz(Object.entries(FILES).map(([p, content]) => ({ name: PREFIX + p, content }))));
  const deps: StageDeps = {
    db, repositories: source, embeddings, log: silentLogger, indexVersion: indexVersion(embeddings), embeddingBatchSize: 16, neuronsPerDay: null,
    limits: { maxArchiveBytes: 50 << 20, maxUnpackedBytes: 200 << 20, maxFiles: 1500, maxFileBytes: 300 << 10, maxStoredTextBytes: 40 << 20 },
  };
  ({ snapshotId } = await enqueueSnapshot(db, { owner: "repomind-fixture", name: "defaults-repo", commitSha: SHA, indexVersion: deps.indexVersion }));
  const lease = await claimJob(db, "answer-defaults-test");
  expect(await runJob(db, lease!, realStageRunners(deps), silentLogger)).toBe("ready");
});

async function trace(question: string, prompt: AnswerPromptVersion) {
  const snapshot = (await getAnswerSnapshot(db, snapshotId))!;
  let t: AnswerTrace | null = null;
  const events: unknown[] = [];
  for await (const e of answerQuestion({ db, router: buildRouter(config, db, new FakeLlmProvider()), embeddings, neuronsPerDay: null, expansion: "off", log: silentLogger, prompt }, { snapshot, question, history: [], requestId: `t-${Math.random()}` }, (x) => (t = x))) events.push(e);
  return t as unknown as AnswerTrace;
}

async function contextOf(paths: string[]) {
  return db.execute<{ chunkId: string; fileId: string; path: string; startLine: number; endLine: number; symbol: string | null; content: string; tokens: number; reason: "hit"; fileRank: number }>(sql`
    SELECT c.id AS "chunkId", c.file_id AS "fileId", f.path, c.start_line AS "startLine", c.end_line AS "endLine", c.symbol_name AS symbol, c.content, 50 AS tokens, 'hit' AS reason, 1 AS "fileRank"
      FROM chunks c JOIN files f ON f.id = c.file_id WHERE c.snapshot_id = ${snapshotId} AND f.path IN ${sql.raw(`(${paths.map((p) => `'${p}'`).join(",")})`)} ORDER BY f.path, c.start_line`);
}
const kindOf = (p: string) => classifyFile(p).kind;

describe("answer.v3 setting defaults", () => {
  it("finds the chunk that assigns the option the code branches on; a docs example with another value is not the default", async () => {
    // The axios case: the code and a docs example are in the context, the defaults file is not.
    const ctx = await contextOf(["lib/runner.js", "docs/retries.md"]);
    const found = await settingDefaults(db, snapshotId, ctx, "In which order does runRetries run the retries by default?", kindOf);
    expect(found.names).toContain("retryOrdering");
    expect(found.chunks.map((c) => c.path)).toEqual(["lib/defaults.js"]);
    expect(found.chunks[0]!.defines).toContain("retryOrdering");
    expect(found.chunks[0]!.content).toContain("retryOrdering: true");
  });

  it("nothing is added when the code in the context already shows the value", async () => {
    const ctx = await contextOf(["lib/runner.js", "lib/defaults.js"]);
    const found = await settingDefaults(db, snapshotId, ctx, "In which order are retries run by default?", kindOf);
    expect(found.chunks).toEqual([]);
  });

  it("answer.v3 end to end: rules in the system prompt; the defaults file is not duplicated when search already found it", async () => {
    const t = await trace("In which order does runRetries run the retries by default?", "answer.v3");
    expect(t.prompt).toBe("answer.v3");
    expect(t.system).toContain("10. Options and settings");
    expect(t.sources.filter((s) => s.path === "lib/defaults.js")).toHaveLength(1);
    expect(t.sources.filter((s) => s.defines).every((s) => s.kind === "source" || s.kind === "config")).toBe(true);
  });

  it("answer.v2 is unchanged: no setting lookup, no defines", async () => {
    const t = await trace("In which order does runRetries run the retries by default?", "answer.v2");
    expect(t.settingNames).toEqual([]);
    expect(t.sources.some((s) => s.defines)).toBe(false);
    expect(t.user).not.toContain("defines=");
  });
});
