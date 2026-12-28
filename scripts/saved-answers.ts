import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type AskEvent, type Citation, githubBlobUrl } from "@/contracts/ask";
import { sql } from "drizzle-orm";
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
const REVIEWED = "evals/saved/reviewed.json";
/** Date of the Stage 5 review the prepared answers come from. */
const REVIEWED_AT = "2026-12-28T00:00:00.000Z";
const MODEL = "gemini-3.5-flash-lite";
const LANGS = ["tr", "en"] as const;
type Lang = (typeof LANGS)[number];

interface QuestionSet {
  repos: Record<string, string>;
  questions: { id: string; repo: string; question: Record<Lang, string>; note?: string; approved?: string }[];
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

interface Reviewed {
  review: string;
  citations: { id: string; path: string; startLine: number; endLine: number }[];
  answer: Record<Lang, string>;
}

/**
 * Code names in a cited sentence (`RFPDupeFilter.request_seen()`, `mergeConfig`)
 * that do not occur in any of the sentence's cited chunks. Used to check that
 * the class or function an answer describes is the one in the cited code.
 */
export function namesNotInCitedCode(answer: string, code: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const sentence of answer.split(/(?<=[.!?:])\s+|\n+/)) {
    const ids = [...sentence.matchAll(/\[\[(c\d+)\]\]/g)].map((m) => m[1]!);
    if (!ids.length) continue;
    const cited = ids.map((id) => code.get(id) ?? "").join("\n");
    for (const m of sentence.matchAll(/`([^`]+)`/g)) {
      const raw = m[1]!.trim();
      // Only identifiers and dotted/called names; literals, paths and expressions are skipped.
      if (!/^[A-Za-z_$#][\w$#]*(?:\.[A-Za-z_$#][\w$#]*)*(?:\(\))?$/.test(raw)) continue;
      if (/^(true|false|null|None|undefined|True|False)$/.test(raw)) continue;
      if (/\.(py|js|ts|tsx|md|rst|json)$/.test(raw)) continue; // a file name, not a code name
      // The described member is the last part (`Downloader.fetch()` -> fetch); the class often sits outside the cited lines.
      const last = raw.replace(/\(\)$/, "").split(".").pop()!;
      if (last.length > 2 && !cited.includes(last)) out.push(`${raw} (${ids.join(",")})`);
    }
  }
  return [...new Set(out)];
}

async function report(db: Database, set: QuestionSet) {
  const done = latestOk(readDrafts());
  const reviewed = (existsSync(REVIEWED) ? (JSON.parse(readFileSync(REVIEWED, "utf8")) as { answers: Record<string, Reviewed> }).answers : {}) as Record<string, Reviewed>;
  const items: unknown[] = [];
  const md: string[] = [
    "# Kayıtlı yanıtlar (Aşama 5)",
    "",
    "Canlı yanıt kapalıyken (günlük kota dolduğunda veya canlı sorunun kapalı olduğu bölgelerde) gösterilecek yanıtlar. Her demo repo için 4 soru, TR ve EN.",
    "",
    `- **Model yanıtı**: üretim yolu (\`answer.v3\`, aynı arama ve bağlam, model \`${MODEL}\` sabit). Ham denemeler: \`${DRAFTS}\` (üzerine yazılmaz). TR ve EN ayrı üretildi; atıflar tek listede birleştirildi, işaretler yeniden numaralandı.`,
    `- **Hazırlanmış ve gözden geçirilmiş yanıt**: incelemeden sonra atıf yapılan koddan elle yazıldı (\`${REVIEWED}\`); arayüzde bu etiketle gösterilir, model çıktısı gibi gösterilmez.`,
    `- Birleşik veri: \`${OUT_JSON}\`. Her atıf snapshot'ta tam bu satırlarla bir parçaya karşılık gelir (denetlendi); "Sembol denetimi" atıflı cümlelerdeki kod adlarının atıf yapılan kodda geçip geçmediğini gösterir.`,
    "- `demo_questions` tablosuna yazılmadı; yayım Aşama 6'da `demo:publish` ile.",
    "",
  ];
  for (const [repo, sha] of Object.entries(set.repos)) {
    const snapshotId = await snapshotFor(db, repo, sha);
    const [snap] = await db.execute<{ owner: string; name: string; commit_sha: string }>(sql`
      SELECT r.owner, r.name, s.commit_sha FROM snapshots s JOIN repositories r ON r.id = s.repository_id WHERE s.id = ${snapshotId}`);
    md.push(`## ${repo} @ \`${sha}\``, "");
    for (const q of set.questions.filter((x) => x.repo === repo)) {
      md.push(`### ${q.id}`, "");
      const tr = done.get(`${q.id}:tr`);
      const en = done.get(`${q.id}:en`);
      const r = reviewed[q.id];
      let answer: Record<Lang, string>;
      let citations: Citation[];
      let origin: "model" | "reviewed";
      let model: string | null;
      let flags: string[] = [];
      if (r) {
        origin = "reviewed";
        model = null;
        answer = r.answer;
        citations = r.citations.map((c) => ({ ...c, url: githubBlobUrl(snap!.owner, snap!.name, snap!.commit_sha, c.path, { start: c.startLine, end: c.endLine }) }));
        for (const c of citations) if (!(await checkCitation(db, snapshotId, c)).valid) throw new Error(`${q.id}: citation ${c.id} ${c.path}:${c.startLine}-${c.endLine} is not a chunk`);
        for (const lang of LANGS) {
          const used = new Set([...answer[lang].matchAll(/\[\[(c\d+)\]\]/g)].map((m) => m[1]));
          const unknown = [...used].filter((id) => !citations.some((c) => c.id === id));
          if (unknown.length) throw new Error(`${q.id} ${lang}: unknown markers ${unknown.join(",")}`);
          const unused = citations.filter((c) => !used.has(c.id)).map((c) => c.id);
          if (unused.length) flags.push(`${lang}: kullanılmayan atıf ${unused.join(",")}`);
        }
      } else {
        if (!tr || !en) {
          md.push(`_Eksik: ${[!tr && "tr", !en && "en"].filter(Boolean).join(", ")} (pnpm saved:draft)._`, "");
          continue;
        }
        origin = "model";
        model = tr.model === en.model ? tr.model : `${tr.model} / ${en.model}`;
        const m = mergeCitations({ tr, en });
        answer = m.answer;
        citations = m.citations;
        flags = [tr.refused && "TR yanıtı ret", en.refused && "EN yanıtı ret", ...[tr, en].flatMap((d) => d.citations.filter((c) => !c.valid).map((c) => `${d.lang} geçersiz atıf ${c.path}:${c.startLine}-${c.endLine} (çıkarıldı)`))].filter((x): x is string => !!x);
      }
      const code = new Map<string, string>();
      for (const c of citations) {
        // The chunk symbol (e.g. a long method split into several chunks) counts as part of the cited code.
        const [sym] = await db.execute<{ symbol_name: string | null }>(sql`
          SELECT c.symbol_name FROM chunks c JOIN files f ON f.id = c.file_id
           WHERE c.snapshot_id = ${snapshotId} AND f.path = ${c.path} AND c.start_line = ${c.startLine} AND c.end_line = ${c.endLine} LIMIT 1`);
        code.set(c.id, `${sym?.symbol_name ?? ""}\n${(await checkCitation(db, snapshotId, c)).code ?? ""}`);
      }
      const unmatched = Object.fromEntries(LANGS.map((l) => [l, namesNotInCitedCode(answer[l], code)]));
      const status = q.approved ? `onaylandı (${q.approved})` : "onay bekliyor";
      items.push({ id: q.id, repo, sha, position: set.questions.filter((x) => x.repo === repo).indexOf(q) + 1, question: q.question, answer, citations, origin, model, answeredAt: origin === "model" ? en!.at : REVIEWED_AT, status, flags });
      md.push(`**Kaynak:** ${origin === "reviewed" ? "Hazırlanmış ve gözden geçirilmiş yanıt" : `model yanıtı (\`${model}\`)`} · **Durum:** ${status}`, "");
      if (r) md.push(`> Gözden geçirme: ${r.review}`, "");
      md.push(`**TR:** ${q.question.tr}`, "", answer.tr, "", `**EN:** ${q.question.en}`, "", answer.en, "");
      if (flags.length) md.push(`> Dikkat: ${flags.join("; ")}`, "");
      if (q.note && !r) md.push(`> İnceleme notu: ${q.note}`, "");
      md.push(`> Sembol denetimi: ${LANGS.map((l) => `${l.toUpperCase()} ${unmatched[l]!.length ? `atıflı kodda bulunmayan: ${unmatched[l]!.map((x) => `\`${x}\``).join(", ")}` : "tüm adlar atıf yapılan kodda var"}`).join("; ")}`, "");
      md.push("<details><summary>Kaynak satırları</summary>", "");
      for (const c of citations) {
        md.push(`**${c.id}** \`${c.path}:${c.startLine}-${c.endLine}\` ([GitHub](${c.url}))`, "", "```" + (c.path.split(".").pop() ?? ""), (code.get(c.id) ?? "").split("\n").slice(1).map((l, i) => `${String(c.startLine + i).padStart(4)}  ${l}`).join("\n"), "```", "");
      }
      md.push("</details>", "");
    }
  }
  writeFileSync(OUT_JSON, `${JSON.stringify({ status: "not published (demo:publish, Stage 6)", model: MODEL, items }, null, 2)}\n`);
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
