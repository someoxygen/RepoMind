import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { DEMO_REPOSITORIES } from "@/modules/repository";

/**
 * `pnpm demo:publish` (plan §10, Stage 6): copies the ready demo snapshots of the
 * local database, and the approved saved answers, to the live database.
 *
 * - One direction only: the source is never written.
 * - Dry run unless `confirm`; every write happens in one target transaction.
 * - Natural keys: repository by lower(owner)/lower(name), snapshot by
 *   (repository, commit_sha, index_version). Child rows keep their source ids.
 * - Idempotent: each snapshot is compared in three parts (content, analysis,
 *   saved answers) by a digest computed the same way on both sides; only the
 *   parts that differ are rewritten, so a second run changes nothing.
 * - Other snapshots of a published repository are deleted only with `prune`.
 * - Stops before writing when the target's migrations differ from the source's
 *   or when the estimated size after the run exceeds `maxBytes`.
 */

export const MAX_TARGET_BYTES = 700 * 1024 * 1024;
/** Rows per insert; files carry up to 300 KB of text each (INDEX_MAX_FILE_BYTES), chunks a 1024-dim vector as text. */
const BATCH_ROWS: Record<string, number> = { files: 40, chunks: 250, file_dependencies: 1000, modules: 500, module_files: 1000 };

export interface SavedItem {
  id: string;
  repo: string;
  sha: string;
  position: number;
  question: { tr: string; en: string };
  answer: { tr: string; en: string };
  citations: { id: string; path: string; startLine: number; endLine: number; url: string }[];
  origin: "model" | "reviewed";
  model: string | null;
  answeredAt: string | null;
}

export interface SavedSet {
  items: SavedItem[];
  /** ids approved in evals/saved/questions.json */
  approved: Set<string>;
}

export function loadSavedSet(answersPath = "evals/saved/answers.json", questionsPath = "evals/saved/questions.json"): SavedSet {
  const answers = JSON.parse(readFileSync(answersPath, "utf8")) as { items: SavedItem[] };
  const questions = JSON.parse(readFileSync(questionsPath, "utf8")) as { questions?: { id: string; approved?: string }[] } | { id: string; approved?: string }[];
  const list = Array.isArray(questions) ? questions : (questions.questions ?? []);
  return { items: answers.items, approved: new Set(list.filter((q) => q.approved).map((q) => q.id)) };
}

type Part = "content" | "analysis" | "answers";

export interface SnapshotPlan {
  repo: string;
  commitSha: string;
  indexVersion: string;
  sourceSnapshotId: string;
  /** Existing target snapshot with the same natural key, if any. */
  targetSnapshotId: string | null;
  action: "insert" | "update" | "unchanged";
  changed: Part[];
  rows: { files: number; chunks: number; dependencies: number; modules: number; answers: number };
  estimatedBytes: number;
}

export interface PublishPlan {
  snapshots: SnapshotPlan[];
  /** Saved answers left out because they are not approved. */
  unapproved: string[];
  /** Other snapshots of the published repositories in the target. */
  pruneCandidates: { repo: string; snapshotId: string; commitSha: string; indexVersion: string }[];
  targetBytesBefore: number;
  estimatedBytesAfter: number;
  maxBytes: number;
}

export interface PublishResult {
  plan: PublishPlan;
  written: boolean;
  pruned: number;
  targetBytesAfter: number | null;
}

export class PublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublishError";
  }
}

interface SourceSnapshot {
  repository_id: string;
  owner: string;
  name: string;
  snapshot_id: string;
  commit_sha: string;
  index_version: string;
}

const repoKey = (owner: string, name: string) => `${owner}/${name}`.toLowerCase();

/** Same database? Compared by host, port and database name (never prints the URL). */
export function sameDatabase(a: string, b: string): boolean {
  const norm = (u: string) => {
    const x = new URL(u);
    return `${x.hostname.toLowerCase()}:${x.port || "5432"}/${decodeURIComponent(x.pathname.slice(1))}`;
  };
  return norm(a) === norm(b);
}

async function migrationHashes(db: postgres.Sql): Promise<string[] | null> {
  const [exists] = await db`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS ok`;
  if (!exists?.ok) return null;
  const rows = await db<{ hash: string }[]>`SELECT hash FROM drizzle.__drizzle_migrations ORDER BY created_at, id`;
  return rows.map((r) => r.hash);
}

async function sourceSnapshots(source: postgres.Sql): Promise<SourceSnapshot[]> {
  // Latest ready snapshot of each demo repository.
  const rows = await source<SourceSnapshot[]>`
    SELECT DISTINCT ON (r.id) r.id AS repository_id, r.owner, r.name, s.id AS snapshot_id, s.commit_sha, s.index_version
      FROM repositories r JOIN snapshots s ON s.repository_id = r.id
     WHERE r.is_demo AND s.status = 'ready'
     ORDER BY r.id, s.ready_at DESC NULLS LAST, s.created_at DESC`;
  const allowed = new Set(DEMO_REPOSITORIES.map((d) => repoKey(d.owner, d.name)));
  const out = rows.filter((r) => allowed.has(repoKey(r.owner, r.name)));
  out.sort((a, b) => repoKey(a.owner, a.name).localeCompare(repoKey(b.owner, b.name)));
  return out;
}

/** Digests computed by the same SQL on both sides. Byte-order collation so both servers sort alike. */
async function digests(db: postgres.Sql, snapshotId: string): Promise<{ content: string; analysis: string }> {
  const [row] = await db<{ content: string; analysis: string }[]>`
    SELECT
      md5(concat_ws('#',
        (SELECT string_agg(concat_ws('|', path, content_hash, language, kind, doc_group, doc_lang, line_count, size_bytes), E'\n' ORDER BY path COLLATE "C")
           FROM files WHERE snapshot_id = ${snapshotId}),
        (SELECT string_agg(concat_ws('|', f.path, c.start_line, c.end_line, c.content_hash, c.embedding_input_hash, md5(c.search_text), c.symbol_name, c.symbol_kind, c.parent_symbol, c.embedding IS NULL), E'\n'
                           ORDER BY f.path COLLATE "C", c.start_line, c.end_line, c.content_hash COLLATE "C")
           FROM chunks c JOIN files f ON f.id = c.file_id WHERE c.snapshot_id = ${snapshotId}),
        (SELECT string_agg(concat_ws('|', sf.path, tf.path, d.import_line, d.specifier, d.kind), E'\n'
                           ORDER BY sf.path COLLATE "C", tf.path COLLATE "C", d.import_line)
           FROM file_dependencies d JOIN files sf ON sf.id = d.source_file_id JOIN files tf ON tf.id = d.target_file_id WHERE d.snapshot_id = ${snapshotId})
      )) AS content,
      md5(concat_ws('#',
        (SELECT jsonb_build_array(status, last_completed_stage, stats, summary, summary_model, analysis, analysis_version, file_class_version, error_code, extract(epoch FROM ready_at))::text
           FROM snapshots WHERE id = ${snapshotId}),
        (SELECT string_agg(concat_ws('|', sf.path, tf.path, d.import_line, d.type_only), E'\n' ORDER BY sf.path COLLATE "C", tf.path COLLATE "C", d.import_line)
           FROM file_dependencies d JOIN files sf ON sf.id = d.source_file_id JOIN files tf ON tf.id = d.target_file_id WHERE d.snapshot_id = ${snapshotId}),
        (SELECT string_agg(concat_ws('|', slug, name::text, description::text, path_patterns::text, origin, kind), E'\n' ORDER BY slug COLLATE "C")
           FROM modules WHERE snapshot_id = ${snapshotId}),
        (SELECT string_agg(m.slug || '|' || f.path, E'\n' ORDER BY m.slug COLLATE "C", f.path COLLATE "C")
           FROM module_files mf JOIN modules m ON m.id = mf.module_id JOIN files f ON f.id = mf.file_id WHERE m.snapshot_id = ${snapshotId})
      )) AS analysis`;
  return row!;
}

interface AnswerRow {
  position: number;
  question: { tr: string; en: string };
  saved_answer: { tr: string; en: string };
  citations: SavedItem["citations"];
  answer_model: string | null;
  answer_origin: "model" | "reviewed";
  answered_at: string | null;
}

/** Canonical JSON (sorted keys) so jsonb key order never matters. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const answersDigest = (rows: AnswerRow[]) =>
  canonical([...rows].sort((a, b) => a.position - b.position).map((r) => ({ ...r, answered_at: r.answered_at ? new Date(r.answered_at).toISOString() : null })));

async function targetAnswers(target: postgres.Sql, snapshotId: string): Promise<AnswerRow[]> {
  const rows = await target<(Omit<AnswerRow, "answered_at"> & { answered_at: Date | null })[]>`
    SELECT position, question, saved_answer, citations, answer_model, answer_origin, answered_at FROM demo_questions WHERE snapshot_id = ${snapshotId}`;
  return rows.map((r) => ({ ...r, answered_at: r.answered_at ? r.answered_at.toISOString() : null }));
}

async function checkCitations(source: postgres.Sql, snapshotId: string, items: SavedItem[]): Promise<void> {
  for (const item of items) {
    for (const c of item.citations) {
      const [hit] = await source`
        SELECT 1 FROM chunks k JOIN files f ON f.id = k.file_id
         WHERE k.snapshot_id = ${snapshotId} AND f.path = ${c.path} AND k.start_line = ${c.startLine} AND k.end_line = ${c.endLine} LIMIT 1`;
      if (!hit) throw new PublishError(`saved answer ${item.id}: citation ${c.id} ${c.path}:${c.startLine}-${c.endLine} is not a chunk of the snapshot`);
    }
  }
}

const TABLES = ["files", "chunks", "file_dependencies", "modules", "module_files"] as const;

/** Average stored bytes (heap + TOAST + indexes) per byte of row data, per table, measured on the source. */
async function sizeFactors(source: postgres.Sql): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const [row] = await source.unsafe<{ f: number | null }[]>(`SELECT pg_total_relation_size('${t}')::float8 / NULLIF(sum(pg_column_size(x.*)), 0) AS f FROM ${t} x`);
    out[t] = Math.max(1, row?.f ?? 1);
  }
  return out;
}

async function snapshotBytes(source: postgres.Sql, snapshotId: string, factors: Record<string, number>) {
  const [r] = await source<{ files: string; chunks: string; deps: string; modules: string; module_files: string; n_files: number; n_chunks: number; n_deps: number; n_modules: number }[]>`
    SELECT
      (SELECT coalesce(sum(pg_column_size(x.*)), 0) FROM files x WHERE snapshot_id = ${snapshotId}) AS files,
      (SELECT coalesce(sum(pg_column_size(x.*)), 0) FROM chunks x WHERE snapshot_id = ${snapshotId}) AS chunks,
      (SELECT coalesce(sum(pg_column_size(x.*)), 0) FROM file_dependencies x WHERE snapshot_id = ${snapshotId}) AS deps,
      (SELECT coalesce(sum(pg_column_size(x.*)), 0) FROM modules x WHERE snapshot_id = ${snapshotId}) AS modules,
      (SELECT coalesce(sum(pg_column_size(x.*)), 0) FROM module_files x JOIN modules m ON m.id = x.module_id WHERE m.snapshot_id = ${snapshotId}) AS module_files,
      (SELECT count(*)::int FROM files WHERE snapshot_id = ${snapshotId}) AS n_files,
      (SELECT count(*)::int FROM chunks WHERE snapshot_id = ${snapshotId}) AS n_chunks,
      (SELECT count(*)::int FROM file_dependencies WHERE snapshot_id = ${snapshotId}) AS n_deps,
      (SELECT count(*)::int FROM modules WHERE snapshot_id = ${snapshotId}) AS n_modules`;
  const bytes =
    Number(r!.files) * factors.files! +
    Number(r!.chunks) * factors.chunks! +
    Number(r!.deps) * factors.file_dependencies! +
    Number(r!.modules) * factors.modules! +
    Number(r!.module_files) * factors.module_files!;
  return { bytes: Math.round(bytes), files: r!.n_files, chunks: r!.n_chunks, dependencies: r!.n_deps, modules: r!.n_modules };
}

function answerRows(items: SavedItem[]): AnswerRow[] {
  return items.map((i) => ({
    position: i.position,
    question: i.question,
    saved_answer: i.answer,
    citations: i.citations,
    answer_model: i.origin === "model" ? i.model : null,
    answer_origin: i.origin,
    answered_at: i.answeredAt ? new Date(i.answeredAt).toISOString() : null,
  }));
}

interface Work {
  src: SourceSnapshot;
  plan: SnapshotPlan;
  targetRepoId: string | null;
  answers: AnswerRow[];
}

async function buildPlan(source: postgres.Sql, target: postgres.Sql, saved: SavedSet, maxBytes: number): Promise<{ plan: PublishPlan; work: Work[] }> {
  const [srcMig, dstMig] = await Promise.all([migrationHashes(source), migrationHashes(target)]);
  if (!srcMig) throw new PublishError("the source database has no migrations table");
  if (!dstMig) throw new PublishError("the target database has no migrations: run `pnpm db:migrate:neon` first (needs approval)");
  if (srcMig.length !== dstMig.length || srcMig.some((h, i) => h !== dstMig[i])) {
    throw new PublishError(`schema mismatch: source has ${srcMig.length} migrations, target ${dstMig.length} (or different ones); migrate the target first`);
  }

  const snaps = await sourceSnapshots(source);
  if (snaps.length === 0) throw new PublishError("no ready demo snapshot in the source database");

  const unapproved = saved.items.filter((i) => !saved.approved.has(i.id)).map((i) => i.id);
  const approvedItems = saved.items.filter((i) => saved.approved.has(i.id));
  for (const item of approvedItems) {
    const s = snaps.find((x) => repoKey(x.owner, x.name) === item.repo.toLowerCase());
    if (!s) throw new PublishError(`saved answer ${item.id}: repository ${item.repo} has no ready demo snapshot`);
    if (!s.commit_sha.startsWith(item.sha)) throw new PublishError(`saved answer ${item.id}: written for ${item.sha}, the demo snapshot is at ${s.commit_sha.slice(0, 12)}`);
  }

  const factors = await sizeFactors(source);
  const work: Work[] = [];
  for (const s of snaps) {
    const items = approvedItems.filter((i) => i.repo.toLowerCase() === repoKey(s.owner, s.name));
    await checkCitations(source, s.snapshot_id, items);
    const answers = answerRows(items);
    const [repo] = await target<{ id: string }[]>`SELECT id FROM repositories WHERE lower(owner) = lower(${s.owner}) AND lower(name) = lower(${s.name})`;
    const [existing] = repo
      ? await target<{ id: string }[]>`SELECT id FROM snapshots WHERE repository_id = ${repo.id} AND commit_sha = ${s.commit_sha} AND index_version = ${s.index_version}`
      : [];
    const size = await snapshotBytes(source, s.snapshot_id, factors);
    const changed: Part[] = [];
    if (!existing) {
      changed.push("content", "analysis", "answers");
    } else {
      const [a, b] = await Promise.all([digests(source, s.snapshot_id), digests(target, existing.id)]);
      if (a.content !== b.content) changed.push("content", "analysis");
      else if (a.analysis !== b.analysis) changed.push("analysis");
      if (answersDigest(answers) !== answersDigest(await targetAnswers(target, existing.id))) changed.push("answers");
    }
    work.push({
      src: s,
      targetRepoId: repo?.id ?? null,
      answers,
      plan: {
        repo: `${s.owner}/${s.name}`,
        commitSha: s.commit_sha,
        indexVersion: s.index_version,
        sourceSnapshotId: s.snapshot_id,
        targetSnapshotId: existing?.id ?? null,
        action: !existing ? "insert" : changed.length ? "update" : "unchanged",
        changed,
        rows: { files: size.files, chunks: size.chunks, dependencies: size.dependencies, modules: size.modules, answers: answers.length },
        estimatedBytes: changed.includes("content") ? size.bytes : 0,
      },
    });
  }

  const pruneCandidates: PublishPlan["pruneCandidates"] = [];
  for (const w of work) {
    if (!w.targetRepoId) continue;
    const others = await target<{ id: string; commit_sha: string; index_version: string }[]>`
      SELECT id, commit_sha, index_version FROM snapshots
       WHERE repository_id = ${w.targetRepoId} AND NOT (commit_sha = ${w.src.commit_sha} AND index_version = ${w.src.index_version})`;
    for (const o of others) pruneCandidates.push({ repo: w.plan.repo, snapshotId: o.id, commitSha: o.commit_sha, indexVersion: o.index_version });
  }

  const [db] = await target<{ bytes: string }[]>`SELECT pg_database_size(current_database()) AS bytes`;
  const before = Number(db!.bytes);
  // Conservative: rewritten rows are counted in full (dead tuples stay until vacuum); pruning is not subtracted.
  const after = before + work.reduce((sum, w) => sum + w.plan.estimatedBytes, 0);
  return {
    plan: { snapshots: work.map((w) => w.plan), unapproved, pruneCandidates, targetBytesBefore: before, estimatedBytesAfter: after, maxBytes },
    work,
  };
}

/** Copies rows in id order, BATCH_ROWS[table] at a time, through json_populate_recordset (types follow the target columns). */
async function copyRows(source: postgres.Sql, tx: postgres.TransactionSql, table: (typeof TABLES)[number], snapshotId: string, targetSnapshotId: string) {
  const [colRow] = await tx<{ cols: string[] }[]>`
    SELECT array_agg(column_name::text ORDER BY ordinal_position) AS cols FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${table} AND is_generated = 'NEVER'`;
  const cols = colRow!.cols;
  const list = cols.map((c) => `"${c}"`).join(", ");
  const where =
    table === "module_files"
      ? `x.module_id IN (SELECT id FROM modules WHERE snapshot_id = $1)`
      : `x.snapshot_id = $1`;
  const key = table === "module_files" ? `x.module_id::text || x.file_id::text` : `x.id::text`;
  let after = "";
  for (;;) {
    const rows = await source.unsafe<{ r: Record<string, unknown>; k: string }[]>(
      `SELECT to_jsonb(x) AS r, ${key} AS k FROM ${table} x WHERE ${where} AND ${key} > $2 ORDER BY ${key} LIMIT ${BATCH_ROWS[table]}`,
      [snapshotId, after],
    );
    if (rows.length === 0) break;
    const payload = rows.map(({ r }) => {
      const row: Record<string, unknown> = {};
      for (const c of cols) row[c] = r[c];
      if ("snapshot_id" in row) row.snapshot_id = targetSnapshotId;
      return row;
    });
    await tx.unsafe(`INSERT INTO ${table} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${table}, $1::text::json)`, [JSON.stringify(payload)]);
    after = rows[rows.length - 1]!.k;
  }
}

async function write(source: postgres.Sql, target: postgres.Sql, work: Work[], prune: PublishPlan["pruneCandidates"]): Promise<number> {
  let pruned = 0;
  await target.begin(async (tx) => {
    for (const w of work) {
      if (w.plan.action === "unchanged") continue;
      const s = w.src;
      const [repoRow] = await source<{ r: Record<string, unknown> }[]>`SELECT to_jsonb(r) AS r FROM repositories r WHERE id = ${s.repository_id}`;
      const repo = repoRow!.r;
      let repoId = w.targetRepoId;
      if (repoId) {
        await tx`UPDATE repositories SET description = ${(repo.description as string | null) ?? null}, license_spdx = ${(repo.license_spdx as string | null) ?? null},
                   default_branch = ${(repo.default_branch as string | null) ?? null}, is_demo = true WHERE id = ${repoId}`;
      } else {
        repoId = s.repository_id;
        await tx`INSERT INTO repositories (id, owner, name, description, license_spdx, default_branch, is_demo, created_at)
                 VALUES (${repoId}, ${s.owner}, ${s.name}, ${(repo.description as string | null) ?? null}, ${(repo.license_spdx as string | null) ?? null},
                         ${(repo.default_branch as string | null) ?? null}, true, ${repo.created_at as string})`;
      }

      const [snapRow] = await source<{ r: Record<string, unknown> }[]>`SELECT to_jsonb(s) AS r FROM snapshots s WHERE id = ${s.snapshot_id}`;
      const snap = { ...snapRow!.r, repository_id: repoId, last_used_at: new Date().toISOString() } as Record<string, unknown>;
      let snapshotId = w.plan.targetSnapshotId;
      const snapCols = ["status", "last_completed_stage", "stats", "summary", "summary_model", "analysis", "analysis_version", "file_class_version", "error_code", "ready_at"];
      if (!snapshotId) {
        snapshotId = s.snapshot_id;
        snap.id = snapshotId;
        await tx.unsafe(
          `INSERT INTO snapshots SELECT * FROM json_populate_record(NULL::snapshots, $1::text::json)`,
          [JSON.stringify(snap)],
        );
      } else if (w.plan.changed.includes("analysis")) {
        await tx.unsafe(
          `UPDATE snapshots t SET ${snapCols.map((c) => `"${c}" = v."${c}"`).join(", ")} FROM json_populate_record(NULL::snapshots, $1::text::json) v WHERE t.id = $2`,
          [JSON.stringify(snap), snapshotId],
        );
      }

      if (w.plan.changed.includes("content")) {
        // Replacing this snapshot's own rows (same natural key), not other data: files cascade to chunks, dependencies and module files.
        await tx`DELETE FROM modules WHERE snapshot_id = ${snapshotId}`;
        await tx`DELETE FROM files WHERE snapshot_id = ${snapshotId}`;
        for (const t of TABLES) await copyRows(source, tx, t, s.snapshot_id, snapshotId);
      } else if (w.plan.changed.includes("analysis")) {
        await tx`DELETE FROM modules WHERE snapshot_id = ${snapshotId}`;
        await copyRows(source, tx, "modules", s.snapshot_id, snapshotId);
        await copyRows(source, tx, "module_files", s.snapshot_id, snapshotId);
        // type_only is set by the analyzing step.
        const deps = await source<{ id: string; type_only: boolean }[]>`SELECT id, type_only FROM file_dependencies WHERE snapshot_id = ${s.snapshot_id}`;
        if (deps.length) {
          await tx.unsafe(
            `UPDATE file_dependencies t SET type_only = v.type_only FROM json_populate_recordset(NULL::file_dependencies, $1::text::json) v WHERE t.id = v.id AND t.snapshot_id = $2`,
            [JSON.stringify(deps), snapshotId],
          );
        }
      }

      if (w.plan.changed.includes("answers")) {
        await tx`DELETE FROM demo_questions WHERE snapshot_id = ${snapshotId}`;
        for (const a of w.answers) {
          await tx`INSERT INTO demo_questions (repository_id, snapshot_id, position, question, saved_answer, citations, answer_model, answer_origin, answered_at)
                   VALUES (${repoId}, ${snapshotId}, ${a.position}, ${tx.json(a.question)}, ${tx.json(a.saved_answer)}, ${tx.json(a.citations)},
                           ${a.answer_model}, ${a.answer_origin}, ${a.answered_at})`;
        }
      }
    }
    for (const p of prune) {
      await tx`DELETE FROM snapshots WHERE id = ${p.snapshotId}`;
      pruned++;
    }
  });
  return pruned;
}

export interface PublishOptions {
  source: postgres.Sql;
  target: postgres.Sql;
  sourceUrl: string;
  targetUrl: string;
  saved: SavedSet;
  confirm?: boolean;
  prune?: boolean;
  maxBytes?: number;
}

export async function publishDemo(opts: PublishOptions): Promise<PublishResult> {
  if (sameDatabase(opts.sourceUrl, opts.targetUrl)) throw new PublishError("source and target are the same database");
  const maxBytes = opts.maxBytes ?? MAX_TARGET_BYTES;
  const { plan, work } = await buildPlan(opts.source, opts.target, opts.saved, maxBytes);
  if (plan.estimatedBytesAfter > maxBytes) {
    throw new PublishError(`estimated target size after publishing is ${mb(plan.estimatedBytesAfter)}, over the ${mb(maxBytes)} limit; nothing written`);
  }
  if (!opts.confirm) return { plan, written: false, pruned: 0, targetBytesAfter: null };
  const prune = opts.prune ? plan.pruneCandidates : [];
  const pruned = await write(opts.source, opts.target, work, prune);
  const [db] = await opts.target<{ bytes: string }[]>`SELECT pg_database_size(current_database()) AS bytes`;
  return { plan, written: true, pruned, targetBytesAfter: Number(db!.bytes) };
}

export const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
