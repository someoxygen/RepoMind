import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AskEvent, Citation } from "@/contracts/ask";
import { type Env, env, resolveEmbeddings, resolveProviders } from "@/infrastructure/config";
import { type Database, createDb } from "@/infrastructure/db";
import { createLogger } from "@/infrastructure/logger";
import { type AnswerDeps, answerQuestion, buildRouter, getAnswerSnapshot, modelLimits } from "@/modules/answer";
import { pacificDayStart, readCounter } from "@/modules/usage";
import { checkCitation, snapshotFor } from "./lib/eval-db";

/**
 * Saved answers (Stage 5): drafts of the TR/EN answers shown when live
 * answers are not available (daily quota used up, region closed). They come
 * from the production answer path (answer.v3, same search and prompt), pinned
 * to gemini-3.5-flash-lite.
 *
 *   pnpm saved:draft            answer every missing (question, language); resumable
 *   pnpm saved:draft --redo id:lang,...   draft these again (the latest draft wins)
 *   pnpm saved:draft --report   only rebuild evals/saved/answers.json and docs/stage-5/saved-answers.md
 *
 * Every attempt is appended to evals/saved/drafts.jsonl (never rewritten).
 * Nothing is written to demo_questions: publishing needs the user's approval
 * (demo:publish, Stage 6).
 */
const QUESTIONS = "evals/saved/questions.json";
const DRAFTS = "evals/saved/drafts.jsonl";
const OUT_JSON = "evals/saved/answers.json";
const OUT_MD = "docs/stage-5/saved-answers.md";
const MODEL = "gemini-3.5-flash-lite";
const LANGS = ["tr", "en"] as const;
type Lang = (typeof LANGS)[number];

interface QuestionSet {
  repos: Record<string, string>;
  questions: { id: string; repo: string; question: Record<Lang, string>; note?: string }[];
}
interface Draft {
  id: string;
  lang: Lang;
  at: string;
  ok: boolean;
  error: string | null;
  model: string | null;
  refused: boolean;
  incomplete: boolean;
  answer: string;
  citations: (Citation & { valid: boolean })[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TRANSIENT = new Set(["RATE_LIMITED", "UPSTREAM_UNAVAILABLE", "STREAM_INTERRUPTED"]);

function readDrafts(): Draft[] {
  if (!existsSync(DRAFTS)) return [];
  return readFileSync(DRAFTS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Draft);
}
/** The latest successful draft per (question, language). */
function latestOk(drafts: Draft[]): Map<string, Draft> {
  const m = new Map<string, Draft>();
  for (const d of drafts) if (d.ok) m.set(`${d.id}:${d.lang}`, d);
  return m;
}

async function draftOne(deps: AnswerDeps, snapshotId: string, id: string, lang: Lang, question: string): Promise<Draft> {
  const snapshot = (await getAnswerSnapshot(deps.db, snapshotId))!;
  const events: AskEvent[] = [];
  for await (const e of answerQuestion(deps, { snapshot, question, history: [], requestId: `saved-${id}-${lang}-${Date.now()}`, pinnedModel: MODEL })) events.push(e);
  const done = events.find((e) => e.type === "done") as Extract<AskEvent, { type: "done" }> | undefined;
  const error = events.find((e) => e.type === "error") as Extract<AskEvent, { type: "error" }> | undefined;
  const citations: Draft["citations"] = [];
  for (const e of events) if (e.type === "citation") citations.push({ ...e.citation, valid: (await checkCitation(deps.db, snapshotId, e.citation)).valid });
  return {
    id, lang, at: new Date().toISOString(), ok: !!done && !done.incomplete, error: error?.code ?? (done ? (done.incomplete ? "INCOMPLETE" : null) : "NO_DONE"),
    model: done?.model ?? null, refused: done?.noEvidence ?? false, incomplete: done?.incomplete ?? false,
    answer: events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join(""), citations,
  };
}

async function draftAll(db: Database, config: Env, set: QuestionSet) {
  const llm = resolveProviders(config).llm;
  if (llm.id !== "gemini") throw new Error("set LLM_PROVIDER=gemini");
  const embeddings = resolveEmbeddings(config);
  if (embeddings.id === "fake") throw new Error("set EMBEDDING_PROVIDER=cloudflare");
  const deps: AnswerDeps = { db, router: buildRouter(config, db, llm, { recordUsage: true }), embeddings, neuronsPerDay: config.QUOTA_CF_NEURONS_PER_DAY, expansion: "off", context: { budgetTokens: config.LLM_CONTEXT_TOKENS }, log: createLogger("warn") };
  const limits = modelLimits(config)[MODEL]!;
  const spacing = Math.ceil((60_000 / limits.rpm) * 1.15);
  const done = latestOk(readDrafts());
  // --redo id:lang,... drafts these again (e.g. a refusal or a wrong answer found in review); the old line stays in the file.
  const redo = process.argv.includes("--redo") ? process.argv[process.argv.indexOf("--redo") + 1]!.split(",") : [];
  for (const k of redo) done.delete(k);
  const snaps: Record<string, string> = {};
  for (const [repo, sha] of Object.entries(set.repos)) snaps[repo] = await snapshotFor(db, repo, sha);
  let last = 0;
  for (const q of set.questions) {
    for (const lang of LANGS) {
      if (done.has(`${q.id}:${lang}`)) continue;
      const row = await readCounter(db, { provider: "gemini", model: MODEL, scope: "model", window: "day", windowStart: pacificDayStart() });
      if (limits.rpd - (row ? row.used_requests + row.reserved_requests : 0) < 1) {
        console.log(`daily quota of ${MODEL} used up; run pnpm saved:draft again after Pacific midnight`);
        return;
      }
      for (let attempt = 0; ; attempt++) {
        const wait = last + spacing - Date.now();
        if (wait > 0) await sleep(wait);
        last = Date.now();
        const d = await draftOne(deps, snaps[q.repo]!, q.id, lang, q.question[lang]);
        appendFileSync(DRAFTS, `${JSON.stringify(d)}\n`);
        console.log(`${q.id} ${lang}: ${d.error ?? (d.refused ? "refused" : "answered")} cites=${d.citations.length} invalid=${d.citations.filter((c) => !c.valid).length}`);
        if (d.ok || !TRANSIENT.has(d.error ?? "") || attempt >= 3) break;
        await sleep(d.error === "RATE_LIMITED" ? 65_000 : 20_000);
      }
    }
  }
}

/**
 * One citation list for both languages (demo_questions keeps one list):
 * the union of the valid citations of the TR and EN answers, renumbered,
 * with the markers of each text rewritten.
 */
export function mergeCitations(texts: Record<Lang, { answer: string; citations: (Citation & { valid: boolean })[] }>): { answer: Record<Lang, string>; citations: Citation[] } {
  const merged: Citation[] = [];
  const key = (c: Citation) => `${c.path}:${c.startLine}-${c.endLine}`;
  const answer = {} as Record<Lang, string>;
  for (const lang of LANGS) {
    const map = new Map<string, string>();
    for (const c of texts[lang].citations) {
      if (!c.valid) continue;
      let m = merged.find((x) => key(x) === key(c));
      if (!m) {
        m = { id: `c${merged.length + 1}`, path: c.path, startLine: c.startLine, endLine: c.endLine, url: c.url };
        merged.push(m);
      }
      map.set(c.id, m.id);
    }
    answer[lang] = texts[lang].answer.replace(/\[\[(c\d+)\]\]/g, (_m, id: string) => (map.has(id) ? `[[${map.get(id)}]]` : ""));
  }
  return { answer, citations: merged };
}

async function report(db: Database, set: QuestionSet) {
  const done = latestOk(readDrafts());
  const items: unknown[] = [];
  const md: string[] = [
    "# Kayıtlı yanıtlar (Aşama 5, onay bekliyor)",
    "",
    "Canlı yanıt kapalıyken (günlük kota dolduğunda veya canlı sorunun kapalı olduğu bölgelerde) gösterilecek yanıtların taslağı. Her demo repo için 4 soru, TR ve EN.",
    "",
    `- Üretim yolu: \`answer.v3\`, aynı arama ve bağlam, model \`${MODEL}\` (sabitlendi). Ham denemeler: \`${DRAFTS}\` (üzerine yazılmaz); birleşik veri: \`${OUT_JSON}\`.`,
    "- TR ve EN yanıtlar ayrı üretildi; atıflar tek listede birleştirildi (`demo_questions.citations` tek liste tutar), işaretler yeniden numaralandı.",
    "- **Durum: taslak.** `demo_questions` tablosuna yazılmadı; onayınızdan sonra `demo:publish` (Aşama 6) ile yayımlanacak.",
    "",
  ];
  for (const [repo, sha] of Object.entries(set.repos)) {
    const snapshotId = await snapshotFor(db, repo, sha);
    md.push(`## ${repo} @ \`${sha}\``, "");
    for (const q of set.questions.filter((x) => x.repo === repo)) {
      const tr = done.get(`${q.id}:tr`);
      const en = done.get(`${q.id}:en`);
      md.push(`### ${q.id}`, "");
      if (!tr || !en) {
        md.push(`_Eksik: ${[!tr && "tr", !en && "en"].filter(Boolean).join(", ")} (pnpm saved:draft)._`, "");
        continue;
      }
      const m = mergeCitations({ tr, en });
      const flags = [tr.refused && "TR yanıtı ret", en.refused && "EN yanıtı ret", ...[tr, en].flatMap((d) => d.citations.filter((c) => !c.valid).map((c) => `${d.lang} geçersiz atıf ${c.path}:${c.startLine}-${c.endLine} (çıkarıldı)`))].filter(Boolean);
      items.push({ id: q.id, repo, sha, position: set.questions.filter((x) => x.repo === repo).indexOf(q) + 1, question: q.question, answer: m.answer, citations: m.citations, model: tr.model === en.model ? tr.model : `${tr.model} / ${en.model}`, answeredAt: en.at, flags });
      md.push(`**TR:** ${q.question.tr}`, "", m.answer.tr, "", `**EN:** ${q.question.en}`, "", m.answer.en, "");
      if (flags.length) md.push(`> Dikkat: ${flags.join("; ")}`, "");
      if (q.note) md.push(`> İnceleme notu: ${q.note}`, "");
      md.push("<details><summary>Kaynak satırları</summary>", "");
      for (const c of m.citations) {
        const code = (await checkCitation(db, snapshotId, c)).code ?? "";
        md.push(`**${c.id}** \`${c.path}:${c.startLine}-${c.endLine}\` ([GitHub](${c.url}))`, "", "```" + (c.path.split(".").pop() ?? ""), code.split("\n").map((l, i) => `${String(c.startLine + i).padStart(4)}  ${l}`).join("\n"), "```", "");
      }
      md.push("</details>", "");
    }
  }
  writeFileSync(OUT_JSON, `${JSON.stringify({ status: "draft (not approved, not published)", model: MODEL, items }, null, 2)}\n`);
  mkdirSync("docs/stage-5", { recursive: true });
  writeFileSync(OUT_MD, md.join("\n"));
  console.log(`wrote ${OUT_JSON} (${items.length} items) and ${OUT_MD}`);
}

async function main() {
  const set = JSON.parse(readFileSync(QUESTIONS, "utf8")) as QuestionSet;
  const config = env();
  const handle = createDb(config.DATABASE_URL, { max: 2 });
  try {
    if (!process.argv.includes("--report")) await draftAll(handle.db, config, set);
    await report(handle.db, set);
  } finally {
    await handle.close();
  }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/saved-answers.ts")) void main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
