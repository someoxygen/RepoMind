import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AskEvent } from "@/contracts/ask";
import { type Env, env, resolveEmbeddings, resolveProviders } from "@/infrastructure/config";
import { type Database, createDb } from "@/infrastructure/db";
import { RouterError } from "@/infrastructure/llm";
import { createLogger } from "@/infrastructure/logger";
import { ANSWER_PROMPTS, type AnswerDeps, type AnswerPromptVersion, type AnswerTrace, CURRENT_ANSWER_PROMPT, answerQuestion, buildRouter, getAnswerSnapshot, modelLimits } from "@/modules/answer";
import { classifyFile } from "@/modules/indexing";
import { DEFAULT_CONTEXT, embedQuery, searchSnapshot } from "@/modules/search";
import { pacificDayStart, readCounter } from "@/modules/usage";
import { checkCitation, snapshotFor } from "./lib/eval-db";
import { JUDGE_SCHEMA, JUDGE_VERSION, type JudgeVerdict, judgeRequest, parseJudge, sample } from "./lib/judge";

/**
 * Stage 5 evaluation (plan §11), split by quota and resumable.
 *
 *   pnpm eval --questions evals/answers/questions-stage5.json --split dev --label baseline [--prompt answer.v3] [--pin gemini-3.5-flash-lite] [--variant name] [--max n]
 *   pnpm eval --resume <runId> [--max n]
 *   pnpm eval --judge <runId> --judge-model gemini-4-hydrogen|gemini-3.5-flash-lite [--max n]
 *   pnpm eval --report <runId>[,<runId>...] [--judge-model m] [--out docs/stage-5/eval-report.md]
 *   pnpm eval --human-review <runId>[,<runId>...] --judge-model m [--fraction 0.3] [--seed 5]
 *
 * A run lives in evals/runs/<runId>/: config.json (written once), state.json
 * (progress), answers.jsonl and judge-<model>.jsonl. The .jsonl files are
 * append-only: every attempt, also one that hit a limit, is a new line and is
 * never overwritten; the latest successful line per question counts.
 *
 * Quota: before every model call the runner reads the day counter of the
 * pinned model (Pacific day) and stops with "daily quota" when it is used up;
 * calls are spaced by the model's RPM. A 429, 503 or broken stream waits and retries (up to 3 times);
 * anything else stops the run, and `--resume` continues with the questions
 * that have no successful line yet.
 */

interface Question {
  id: string;
  split: string;
  lang: "tr" | "en";
  repo: string;
  answerable: boolean;
  setting?: boolean;
  expected: string[];
  facts?: string;
  question: string;
}
interface RunConfig {
  runId: string;
  createdAt: string;
  questions: string;
  split: string;
  prompt: AnswerPromptVersion;
  pinnedModel: string;
  variant: string;
  repos: Record<string, string>;
}
interface AnswerLine {
  id: string;
  attempt: number;
  at: string;
  ok: boolean;
  error: string | null;
  model: string | null;
  answer: string;
  refused: boolean;
  incomplete: boolean;
  intent: string | null;
  citations: { id: string; path: string; startLine: number; endLine: number; url: string; kind: string; valid: boolean; problem?: string; code: string | null }[];
  dropped: string[];
  sources: { id: string; path: string; lines: string; kind: string; defines?: string[] }[];
  settingNames: string[];
  extraTerms: string[];
  /** Chunks added by a context experiment (Stage 5 links run; 0 otherwise). */
  linked: number;
  top5: string[];
  recall5: number | null;
  expectedInContext: number | null;
  expectedCited: number | null;
  timings: { searchMs: number | null; firstTextMs: number | null; totalMs: number };
  usage: { inputTokens: number; outputTokens: number; thoughtTokens: number } | null;
}
interface JudgeLine {
  id: string;
  attempt: number;
  at: string;
  judgeVersion: string;
  judgeModel: string;
  ok: boolean;
  error: string | null;
  verdict: JudgeVerdict | null;
  ms: number;
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
/** EVAL_RUNS_DIR: scratch runs (e.g. a fake-LLM dry run) outside the committed history. */
const RUNS = process.env.EVAL_RUNS_DIR ?? "evals/runs";
const runDir = (id: string) => `${RUNS}/${id}`;
/** A question gets up to this many extra attempts after 429/503/broken streams. */
const MAX_RETRIES = 3;
const TRANSIENT = new Set(["RATE_LIMITED", "UNAVAILABLE", "UPSTREAM_UNAVAILABLE", "STREAM_INTERRUPTED"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Context variants compared on the dev split only. Each is a set of AnswerDeps
 * overrides; "current" is the production setup.
 */
const VARIANTS: Record<string, Partial<AnswerDeps>> = {
  current: {},
  // Stage 5 follow-up: query expansion (expand.v1 on LLM_CHAIN_EXPAND) for every question, tried once on dev.
  expansion: { expansion: "all" },
  // Stage 5 tried "links" (definitions of the symbols the top source chunks call or read) and "readers"
  // (code that reads a setting whose default is in the context). Neither helped on dev; both were removed
  // (docs/stage-5/README.md). Their runs stay in evals/runs.
};

function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T);
}
/** Latest successful line per id (the files are append-only). */
function latest<T extends { id: string; ok: boolean }>(lines: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const l of lines) if (l.ok) out.set(l.id, l);
  return out;
}
function loadQuestions(cfg: Pick<RunConfig, "questions" | "split">): { repos: Record<string, string>; questions: Question[] } {
  const spec = JSON.parse(readFileSync(cfg.questions, "utf8")) as { repos: Record<string, string>; questions: Question[] };
  return { repos: spec.repos, questions: spec.questions.filter((q) => cfg.split === "all" || q.split === cfg.split) };
}

/** Requests left today for a model (Pacific day), from quota_counters. */
async function leftToday(db: Database, config: Env, model: string): Promise<number> {
  const limit = modelLimits(config)[model]?.rpd ?? 0;
  const row = await readCounter(db, { provider: "gemini", model, scope: "model", window: "day", windowStart: pacificDayStart() });
  return limit - (row ? row.used_requests + row.reserved_requests : 0);
}
const spacingMs = (config: Env, model: string) => Math.ceil((60_000 / (modelLimits(config)[model]?.rpm ?? 4)) * 1.15);

function writeState(id: string, state: Record<string, unknown>) {
  writeFileSync(`${runDir(id)}/state.json`, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`);
}

async function answerRun(db: Database, config: Env, runId: string, max: number) {
  const cfg = JSON.parse(readFileSync(`${runDir(runId)}/config.json`, "utf8")) as RunConfig;
  const { questions } = loadQuestions(cfg);
  const file = `${runDir(runId)}/answers.jsonl`;
  const lines = readJsonl<AnswerLine>(file);
  const done = latest(lines);
  const todo = questions.filter((q) => !done.has(q.id));
  const llm = resolveProviders(config).llm;
  // A fake-LLM dry run (context only) is allowed into a scratch runs directory, never into evals/runs.
  if (llm.id !== "gemini" && !process.env.EVAL_RUNS_DIR) throw new Error("set LLM_PROVIDER=gemini (or EVAL_RUNS_DIR for a fake dry run)");
  const embeddings = resolveEmbeddings(config);
  if (embeddings.id === "fake") throw new Error("set EMBEDDING_PROVIDER=cloudflare");
  const router = buildRouter(config, db, llm, { recordUsage: true });
  const snaps: Record<string, string> = {};
  for (const [repo, sha] of Object.entries(cfg.repos)) snaps[repo] = await snapshotFor(db, repo, sha);
  const deps: AnswerDeps = { db, router, embeddings, neuronsPerDay: config.QUOTA_CF_NEURONS_PER_DAY, expansion: "off", prompt: cfg.prompt, context: { budgetTokens: config.LLM_CONTEXT_TOKENS }, log: createLogger("warn"), ...VARIANTS[cfg.variant] };
  let stopped: string | null = null;
  let calls = 0;
  let lastCall = 0;
  for (const q of todo) {
    if (calls >= max) {
      stopped = `--max ${max} reached`;
      break;
    }
    if ((await leftToday(db, config, cfg.pinnedModel)) < 1) {
      stopped = `daily quota of ${cfg.pinnedModel} used up (resets at Pacific midnight)`;
      break;
    }
    let retries = 0;
    for (;;) {
      const wait = lastCall + spacingMs(config, cfg.pinnedModel) - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      calls++;
      const attempt = lines.filter((l) => l.id === q.id).length + 1;
      const line = await answerOne(db, deps, cfg, q, snaps[q.repo]!, attempt);
      lines.push(line);
      appendFileSync(file, `${JSON.stringify(line)}\n`);
      console.log(`${q.id} #${attempt}: ${line.error ?? (line.refused ? "refused" : "answered")} cites=${line.citations.length} invalid=${line.citations.filter((c) => !c.valid).length} recall5=${line.recall5 ?? "-"}`);
      if (line.ok) break;
      // Transient errors get one more attempt (the failed one stays in the file).
      if (TRANSIENT.has(line.error ?? "") && retries < MAX_RETRIES && calls < max) {
        retries++;
        await sleep(line.error === "RATE_LIMITED" ? 65_000 : 20_000);
        continue;
      }
      stopped = `${line.error} on ${q.id}`;
      break;
    }
    if (stopped) break;
  }
  const finished = latest(lines);
  const remaining = questions.filter((q) => !finished.has(q.id)).map((q) => q.id);
  writeState(runId, { phase: "answers", done: questions.length - remaining.length, total: questions.length, remaining, stopped });
  console.log(remaining.length ? `stopped: ${stopped ?? "-"}; ${remaining.length} left. Continue with: pnpm eval --resume ${runId}` : `all ${questions.length} answered`);
}

async function answerOne(db: Database, deps: AnswerDeps, cfg: RunConfig, q: Question, snapshotId: string, attempt: number): Promise<AnswerLine> {
  const snapshot = (await getAnswerSnapshot(db, snapshotId))!;
  const requestId = `eval-${cfg.runId}-${q.id}-${attempt}`;
  let trace: AnswerTrace | null = null;
  const events: AskEvent[] = [];
  const t0 = performance.now();
  for await (const e of answerQuestion(deps, { snapshot, question: q.question, history: [], requestId, pinnedModel: cfg.pinnedModel }, (t) => (trace = t))) events.push(e);
  const totalMs = Math.round(performance.now() - t0);
  const done = events.find((e) => e.type === "done") as Extract<AskEvent, { type: "done" }> | undefined;
  const error = events.find((e) => e.type === "error") as Extract<AskEvent, { type: "error" }> | undefined;
  const answer = events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
  const citations: AnswerLine["citations"] = [];
  for (const e of events) if (e.type === "citation") citations.push({ ...e.citation, kind: classifyFile(e.citation.path).kind ?? "other", ...(await checkCitation(db, snapshotId, e.citation)) });
  const t = trace as AnswerTrace | null;
  // Recall@5: the ranked files of the same search (the query vector comes from the cache).
  let top5: string[] = [];
  let recall5: number | null = null;
  if (q.expected.length && t) {
    const vec = (await embedQuery({ db, embeddings: deps.embeddings, neuronsPerDay: deps.neuronsPerDay, requestId }, t.searchText)).vector;
    const r = await searchSnapshot(db, snapshotId, { text: t.searchText, vector: vec, extraTerms: t.extraTerms ?? [] }, { mode: "hybrid_priority", context: null });
    const files = r.files.slice(0, 5);
    top5 = files.map((f) => f.path);
    const found = new Set(files.flatMap((f) => [f.path, ...f.translations]).filter((p) => q.expected.includes(p)));
    recall5 = found.size / q.expected.length;
  }
  const frac = (paths: string[]) => (q.expected.length ? q.expected.filter((p) => paths.includes(p)).length / q.expected.length : null);
  return {
    id: q.id, attempt, at: new Date().toISOString(), ok: !!done, error: error?.code ?? (done ? null : "NO_DONE"),
    model: done?.model ?? null, answer, refused: done?.noEvidence ?? false, incomplete: done?.incomplete ?? false,
    intent: t?.intent ?? null, citations, dropped: t?.dropped ?? [],
    sources: t?.sources.map((s) => ({ id: s.id, path: s.path, lines: `${s.startLine}-${s.endLine}`, kind: s.kind, ...(s.defines ? { defines: s.defines } : {}) })) ?? [],
    settingNames: t?.settingNames ?? [], extraTerms: t?.extraTerms ?? [], linked: 0, top5, recall5,
    expectedInContext: frac(t?.sources.map((s) => s.path) ?? []), expectedCited: frac(citations.map((c) => c.path)),
    timings: { searchMs: done?.timings.searchMs ?? null, firstTextMs: done?.timings.firstTextMs ?? null, totalMs },
    usage: done?.usage ?? null,
  };
}

async function judgeRun(db: Database, config: Env, runId: string, judgeModel: string, max: number) {
  const cfg = JSON.parse(readFileSync(`${runDir(runId)}/config.json`, "utf8")) as RunConfig;
  const { questions } = loadQuestions(cfg);
  const answers = latest(readJsonl<AnswerLine>(`${runDir(runId)}/answers.jsonl`));
  const file = `${runDir(runId)}/judge-${judgeModel}.jsonl`;
  const lines = readJsonl<JudgeLine>(file);
  const done = latest(lines);
  const llm = resolveProviders(config).llm;
  if (llm.id !== "gemini") throw new Error("set LLM_PROVIDER=gemini");
  const router = buildRouter(config, db, llm, { recordUsage: true });
  let stopped: string | null = null;
  let calls = 0;
  let lastCall = 0;
  for (const q of questions) {
    const a = answers.get(q.id);
    if (!a || done.has(q.id)) continue;
    if (calls >= max) {
      stopped = `--max ${max} reached`;
      break;
    }
    if ((await leftToday(db, config, judgeModel)) < 1) {
      stopped = `daily quota of ${judgeModel} used up (resets at Pacific midnight)`;
      break;
    }
    let retries = 0;
    for (;;) {
      const wait = lastCall + spacingMs(config, judgeModel) - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      calls++;
      const line = await judgeOne(router, runId, q, a, judgeModel, lines.filter((l) => l.id === q.id).length + 1);
      lines.push(line);
      appendFileSync(file, `${JSON.stringify(line)}\n`);
      console.log(`${q.id} #${line.attempt}: ${line.error ?? `${line.verdict!.correctness}, ${line.verdict!.citations.filter((c) => c.verdict === "supported").length}/${line.verdict!.citations.length} supported`} (${line.ms} ms)`);
      if (line.ok) break;
      if (TRANSIENT.has(line.error ?? "") && retries < MAX_RETRIES && calls < max) {
        retries++;
        await sleep(line.error === "RATE_LIMITED" ? 65_000 : 20_000);
        continue;
      }
      stopped = `${line.error} on ${q.id}`;
      break;
    }
    if (stopped) break;
  }
  const finished = latest(lines);
  const remaining = questions.filter((q) => answers.has(q.id) && !finished.has(q.id)).map((q) => q.id);
  const st = existsSync(`${runDir(runId)}/state.json`) ? JSON.parse(readFileSync(`${runDir(runId)}/state.json`, "utf8")) : {};
  writeState(runId, { ...st, [`judge:${judgeModel}`]: { done: finished.size, remaining, stopped } });
  console.log(remaining.length ? `judge stopped: ${stopped ?? "-"}; ${remaining.length} left. Continue with: pnpm eval --judge ${runId} --judge-model ${judgeModel}` : `judge done (${finished.size})`);
}

async function judgeOne(router: ReturnType<typeof buildRouter>, runId: string, q: Question, a: AnswerLine, judgeModel: string, attempt: number): Promise<JudgeLine> {
  // Blind: only question, reference, answer text and cited lines go to the judge.
  const { system, user } = judgeRequest({ question: q.question, answerable: q.answerable, facts: q.facts ?? "", answer: a.answer, refused: a.refused, citations: a.citations.map(({ id, path, startLine, endLine, code }) => ({ id, path, startLine, endLine, code })) });
  const t0 = performance.now();
  let text = "";
  let error: string | null = null;
  let verdict: JudgeVerdict | null = null;
  try {
    for await (const ev of router.route("judge", { system, messages: [{ role: "user", content: user }], responseSchema: JUDGE_SCHEMA as unknown as Record<string, unknown> }, { requestId: `judge-${runId}-${q.id}-${attempt}`, pinnedModel: judgeModel })) {
      if (ev.type === "text") text += ev.text;
    }
    verdict = parseJudge(text, a.citations.map((c) => c.id));
  } catch (e) {
    error = e instanceof RouterError ? e.code : e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "unknown";
  }
  return { id: q.id, attempt, at: new Date().toISOString(), judgeVersion: JUDGE_VERSION, judgeModel, ok: !!verdict, error, verdict, ms: Math.round(performance.now() - t0) };
}

interface Summary {
  runId: string;
  split: string;
  prompt: string;
  pinnedModel: string;
  variant: string;
  questions: number;
  answered: number;
  recall5: number | null;
  expectedInContext: number | null;
  validCitations: { valid: number; all: number; droppedMarkers: number };
  unanswerableRefused: { ok: number; all: number };
  answerableRefused: { n: number; all: number };
  judge: { model: string; judged: number; supported: number; partial: number; unsupported: number; correctness: Record<string, number> } | null;
}

function summarize(runId: string, judgeModel?: string): Summary {
  const cfg = JSON.parse(readFileSync(`${runDir(runId)}/config.json`, "utf8")) as RunConfig;
  const { questions } = loadQuestions(cfg);
  const answers = latest(readJsonl<AnswerLine>(`${runDir(runId)}/answers.jsonl`));
  const rs = questions.map((q) => ({ q, a: answers.get(q.id) })).filter((x): x is { q: Question; a: AnswerLine } => !!x.a);
  const withExpected = rs.filter((x) => x.q.expected.length);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const cites = rs.flatMap((x) => x.a.citations);
  let judge: Summary["judge"] = null;
  if (judgeModel && existsSync(`${runDir(runId)}/judge-${judgeModel}.jsonl`)) {
    const js = [...latest(readJsonl<JudgeLine>(`${runDir(runId)}/judge-${judgeModel}.jsonl`)).values()];
    const cv = js.flatMap((j) => j.verdict!.citations);
    const correctness: Record<string, number> = {};
    for (const j of js) correctness[j.verdict!.correctness] = (correctness[j.verdict!.correctness] ?? 0) + 1;
    judge = { model: judgeModel, judged: js.length, supported: cv.filter((c) => c.verdict === "supported").length, partial: cv.filter((c) => c.verdict === "partial").length, unsupported: cv.filter((c) => c.verdict === "unsupported").length, correctness };
  }
  return {
    runId, split: cfg.split, prompt: cfg.prompt, pinnedModel: cfg.pinnedModel, variant: cfg.variant, questions: questions.length, answered: rs.length,
    recall5: mean(withExpected.map((x) => x.a.recall5 ?? 0)),
    expectedInContext: mean(withExpected.map((x) => x.a.expectedInContext ?? 0)),
    validCitations: { valid: cites.filter((c) => c.valid).length, all: cites.length, droppedMarkers: rs.reduce((n, x) => n + x.a.dropped.length, 0) },
    unanswerableRefused: { ok: rs.filter((x) => !x.q.answerable && x.a.refused).length, all: rs.filter((x) => !x.q.answerable).length },
    answerableRefused: { n: rs.filter((x) => x.q.answerable && x.a.refused).length, all: rs.filter((x) => x.q.answerable).length },
    judge,
  };
}

const pct = (x: number | null) => (x === null ? "-" : `${(x * 100).toFixed(1)}%`);
const LANG_BY_EXT: Record<string, string> = { js: "js", ts: "ts", tsx: "tsx", py: "python", md: "md", rst: "rst", json: "json", toml: "toml", yml: "yaml", yaml: "yaml" };
function codeBlock(c: { path: string; startLine: number; endLine: number; code: string | null }): string[] {
  if (!c.code) return ["(code not available)"];
  const fence = c.code.includes("```") ? "~~~~" : "```";
  const width = String(c.endLine).length;
  return [`${fence}${LANG_BY_EXT[c.path.split(".").pop() ?? ""] ?? ""}`, ...c.code.split("\n").map((l, i) => `${String(c.startLine + i).padStart(width)}  ${l}`), fence];
}

function summaryTable(sums: Summary[]): string[] {
  const out = ["| Run | Split | Prompt | Variant | Answered | Recall@5 | Expected file in context | Valid citations | Removed markers | Unanswerable refused | Answerable refused | Judge | Supported citations | Correct / partial / wrong |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const s of sums) {
    const j = s.judge;
    const cv = j ? j.supported + j.partial + j.unsupported : 0;
    out.push(`| ${s.runId} | ${s.split} | \`${s.prompt}\` | ${s.variant} | ${s.answered}/${s.questions} | ${pct(s.recall5)} | ${pct(s.expectedInContext)} | ${s.validCitations.valid}/${s.validCitations.all} | ${s.validCitations.droppedMarkers} | ${s.unanswerableRefused.ok}/${s.unanswerableRefused.all} | ${s.answerableRefused.n}/${s.answerableRefused.all} | ${j ? `\`${j.model}\` (${j.judged})` : "-"} | ${j ? `${j.supported}/${cv} (${pct(cv ? j.supported / cv : null)}); partial ${j.partial}` : "-"} | ${j ? `${j.correctness.correct ?? 0} / ${j.correctness.partial ?? 0} / ${j.correctness.wrong ?? 0}${j.correctness.refused_correctly ? `; refused ok ${j.correctness.refused_correctly}` : ""}${j.correctness.refused_wrongly ? `; refused wrongly ${j.correctness.refused_wrongly}` : ""}${j.correctness.invented ? `; invented ${j.correctness.invented}` : ""}` : "-"} |`);
  }
  return out;
}

function report(runIds: string[], judgeModel: string | undefined, outPath: string) {
  const sums = runIds.map((id) => summarize(id, judgeModel));
  const out = [`# Stage 5 evaluation runs`, "", `Generated by \`pnpm eval --report\` from \`evals/runs/<runId>/\` (append-only raw lines; the latest successful line per question counts). Recall@5: share of the expected files among the top 5 ranked files (hybrid_priority), averaged over answerable questions. Valid citation: the file, the lines and a chunk with exactly these lines exist in the snapshot. Supported: the judge says the cited lines support the claim the marker is attached to.`, "", ...summaryTable(sums), ""];
  for (const id of runIds) {
    const cfg = JSON.parse(readFileSync(`${runDir(id)}/config.json`, "utf8")) as RunConfig;
    const { questions } = loadQuestions(cfg);
    const answers = latest(readJsonl<AnswerLine>(`${runDir(id)}/answers.jsonl`));
    const judged = judgeModel ? latest(readJsonl<JudgeLine>(`${runDir(id)}/judge-${judgeModel}.jsonl`)) : new Map<string, JudgeLine>();
    out.push(`## ${id}`, "", "| Question | Lang | Kind | Result | Recall@5 | Citations valid | Judge: correctness | Judge: supported |", "|---|---|---|---|---|---|---|---|");
    for (const q of questions) {
      const a = answers.get(q.id);
      const j = judged.get(q.id)?.verdict;
      out.push(`| ${q.id} | ${q.lang} | ${q.answerable ? (q.setting ? "setting" : "code") : "unanswerable"} | ${a ? (a.refused ? "refused" : "answered") : "missing"} | ${a?.recall5 === null || !a ? "-" : pct(a.recall5)} | ${a ? `${a.citations.filter((c) => c.valid).length}/${a.citations.length}` : "-"} | ${j?.correctness ?? "-"} | ${j ? `${j.citations.filter((c) => c.verdict === "supported").length}/${j.citations.length}` : "-"} |`);
    }
    out.push("");
  }
  mkdirSync(outPath.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(outPath, `${out.join("\n")}\n`);
  for (const id of runIds) writeFileSync(`${runDir(id)}/summary${judgeModel ? `-${judgeModel}` : ""}.json`, `${JSON.stringify(sums.find((s) => s.runId === id), null, 2)}\n`);
  console.log(summaryTable(sums).join("\n"));
  console.log(`wrote ${outPath}`);
}

/** 30% of the judged answers (fixed seed) with everything a person needs to check the judge. */
function humanReview(runIds: string[], judgeModel: string, fraction: number, seed: number) {
  const items: { runId: string; q: Question; a: AnswerLine; j: JudgeLine }[] = [];
  for (const id of runIds) {
    const cfg = JSON.parse(readFileSync(`${runDir(id)}/config.json`, "utf8")) as RunConfig;
    const answers = latest(readJsonl<AnswerLine>(`${runDir(id)}/answers.jsonl`));
    const judged = latest(readJsonl<JudgeLine>(`${runDir(id)}/judge-${judgeModel}.jsonl`));
    for (const q of loadQuestions(cfg).questions) if (answers.get(q.id) && judged.get(q.id)) items.push({ runId: id, q, a: answers.get(q.id)!, j: judged.get(q.id)! });
  }
  const picked = sample(items, fraction, seed);
  const out = [`# Human check of the judge (${picked.length} of ${items.length} judged answers, ${Math.round(fraction * 100)}%, seed ${seed})`, "", `Judge \`${judgeModel}\` (\`${JUDGE_VERSION}\`). The judge saw only the question, the reference facts, the answer text and the cited lines; it was not told which model wrote the answer. For each item please mark whether you agree with the judge's overall verdict and with each citation verdict. The agreement rate goes into the Stage 5 report.`, ""];
  for (const [n, { runId, q, a, j }] of picked.entries()) {
    const v = j.verdict!;
    out.push(`## ${n + 1}. ${q.id} (${runId})`, "", `**${q.repo}** · ${q.lang.toUpperCase()} · ${q.answerable ? (q.setting ? "depends on a default setting" : "code") : "not answerable (expected: refusal)"}`, "", `> ${q.question}`, "", `**Reference (from the code):** ${q.facts}`, "", "**Answer:**", "", ...a.answer.split("\n").map((l) => `> ${l}`), "");
    out.push(`**Judge overall:** \`${v.correctness}\` — ${v.reason}`, "", "- [ ] I agree with the overall verdict   - [ ] I disagree (my verdict: ______)", "");
    for (const c of a.citations) {
      const cv = v.citations.find((x) => x.id === c.id);
      out.push(`### [[${c.id}]] \`${c.path}:${c.startLine}-${c.endLine}\` ${c.valid ? "" : "(invalid)"}`, "", `**Judge:** \`${cv?.verdict ?? "-"}\` — ${cv?.reason ?? ""}`, "", "- [ ] agree   - [ ] disagree", "", ...codeBlock(c), "");
    }
  }
  const path = `${runDir(runIds.at(-1)!)}/human-review.md`;
  writeFileSync(path, `${out.join("\n")}\n`);
  console.log(`wrote ${path} (${picked.length} items: ${picked.map((p) => p.q.id).join(", ")})`);
}

async function main() {
  const config = env();
  const handle = createDb(config.DATABASE_URL, { max: 4 });
  const { db } = handle;
  const max = Number(arg("--max") ?? Infinity);
  try {
    if (arg("--report")) return report(arg("--report")!.split(","), arg("--judge-model"), arg("--out") ?? "docs/stage-5/eval-runs.md");
    if (arg("--human-review")) return humanReview(arg("--human-review")!.split(","), arg("--judge-model") ?? "gemini-3.5-flash-lite", Number(arg("--fraction") ?? 0.3), Number(arg("--seed") ?? 5));
    if (arg("--judge")) return await judgeRun(db, config, arg("--judge")!, arg("--judge-model") ?? "gemini-3.5-flash-lite", max);
    if (arg("--resume")) return await answerRun(db, config, arg("--resume")!, max);
    const questions = arg("--questions") ?? "evals/answers/questions-stage5.json";
    const split = arg("--split") ?? "dev";
    const prompt = (arg("--prompt") ?? CURRENT_ANSWER_PROMPT) as AnswerPromptVersion;
    if (!ANSWER_PROMPTS.includes(prompt)) throw new Error(`--prompt must be one of ${ANSWER_PROMPTS.join(", ")}`);
    const variant = arg("--variant") ?? "current";
    if (!VARIANTS[variant]) throw new Error(`--variant must be one of ${Object.keys(VARIANTS).join(", ")}`);
    const label = arg("--label") ?? variant;
    const runId = `${new Date().toISOString().slice(0, 10)}-${split}-${label}`;
    if (existsSync(runDir(runId))) throw new Error(`${runDir(runId)} exists; runs are never overwritten (use --resume ${runId} or another --label)`);
    mkdirSync(runDir(runId), { recursive: true });
    const cfg: RunConfig = { runId, createdAt: new Date().toISOString(), questions, split, prompt, pinnedModel: arg("--pin") ?? "gemini-3.5-flash-lite", variant, repos: loadQuestions({ questions, split }).repos };
    writeFileSync(`${runDir(runId)}/config.json`, `${JSON.stringify({ ...cfg, context: { ...DEFAULT_CONTEXT, budgetTokens: config.LLM_CONTEXT_TOKENS }, expansion: VARIANTS[cfg.variant]?.expansion ?? "off" }, null, 2)}\n`);
    console.log(`run ${runId}`);
    await answerRun(db, config, runId, max);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
