import { z } from "zod";
import type { LlmCallRecord, LocalizedText, RepoAnalysis } from "@/contracts/architecture";
import { type ModelRouter, RouterError } from "@/infrastructure/llm";
import type { ModuleDraft } from "./grouping";
import { ANALYZE_PROMPT_VERSION, ANALYZE_SCHEMA, type AnalysisPromptInput, MAX_MOVES, analyzeSystem, analyzeUserMessage, repairMessage } from "./prompts/analyze.v2";
import { fixTurkishDeep } from "./tr-terms";

/**
 * LLM part of the repo analysis (Stage 4). At most two calls per run: the
 * analysis, and one repair call when validation finds hard errors. Output is
 * parsed with Zod and checked against the snapshot: every path must exist,
 * every module must be named, no links or HTML. Whatever still fails after
 * the repair is dropped (or falls back to folder names), never stored.
 */

export const MAX_ANALYSIS_CALLS = 2;

const text2 = z.object({ tr: z.string().trim().min(1).max(600), en: z.string().trim().min(1).max(600) });
const claim = text2.extend({ sources: z.array(z.string()).max(3) });
const rawSchema = z.object({
  purpose: claim,
  highlights: z.array(claim).max(5),
  readingOrder: z.array(z.object({ path: z.string(), reason: text2 })).max(8),
  modules: z.array(z.object({ slug: z.string(), name: text2, description: text2 })),
  moves: z.array(z.object({ file: z.string(), to: z.string(), reason: z.string().max(400) })).max(MAX_MOVES),
});
type RawAnalysis = z.infer<typeof rawSchema>;

export interface AnalysisContext {
  /** Every file path of the snapshot. */
  paths: Set<string>;
  modules: { slug: string; kind: "code" | "tests" | "other"; files: string[] }[];
  /** Package names a backticked import specifier may start with (`hono/jsx`, `@scope/x`): the repo name and its dependencies. */
  packageNames: Set<string>;
}

export interface ValidatedAnalysis {
  purpose: LocalizedText & { sources: string[] };
  highlights: (LocalizedText & { sources: string[] })[];
  readingOrder: { path: string; reason: LocalizedText }[];
  names: Map<string, { name: LocalizedText; description: LocalizedText }>;
  moves: { file: string; to: string; reason: string }[];
}

/** Model text echoed in error messages (stored, and sent back in the repair call): only plain path/slug tokens. */
const safe = (v: string) => (/^[\w./@-]{1,160}$/.test(v) ? v : "(invalid value)");

const FORBIDDEN = /https?:\/\/|www\.|<\/?[a-z][a-z0-9-]*(\s[^>]*)?>|\]\(|javascript:/i;
const NAME_MAX = 60;
const DESCRIPTION_MAX = 400;

/** Parses the model's JSON text: hard errors (repair) and soft drops (removed silently, reported). */
export function validateAnalysis(text: string, ctx: AnalysisContext): { value: ValidatedAnalysis | null; errors: string[]; dropped: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return { value: null, errors: ["the output is not valid JSON"], dropped: [] };
  }
  const parsed = rawSchema.safeParse(json);
  if (!parsed.success) return { value: null, errors: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`), dropped: [] };
  // Turkish terms (tr-terms.ts) are fixed here, so every new analysis keeps them.
  const raw: RawAnalysis = fixTurkishDeep(parsed.data);
  const errors: string[] = [];
  const dropped: string[] = [];
  const dirs = directoriesOf(ctx.paths);
  const basenames = new Set([...ctx.paths].map((p) => p.split("/").pop()!));

  const checkText = (where: string, t: LocalizedText): boolean => {
    let ok = true;
    for (const lang of ["tr", "en"] as const) {
      const s = t[lang];
      if (FORBIDDEN.test(s)) {
        errors.push(`${where}.${lang} contains a link, URL or HTML`);
        ok = false;
      }
      for (const p of backtickedPaths(s)) {
        const pkg = p.startsWith("@") || ctx.packageNames.has(p.split("/")[0]!);
        if (!pkg && !ctx.paths.has(p) && !dirs.has(p.replace(/\/$/, "")) && !(p.indexOf("/") === -1 && basenames.has(p))) {
          errors.push(`${where}.${lang} names \`${safe(p)}\`, which is not a file or folder of this repository`);
          ok = false;
        }
      }
    }
    return ok;
  };
  const validSources = (where: string, sources: string[]) => {
    const good = sources.filter((s) => ctx.paths.has(s.replace(/^\.\//, "")));
    for (const s of sources) if (!good.includes(s)) errors.push(`${where}.sources: \`${safe(s)}\` is not a file of this repository`);
    return good.map((s) => s.replace(/^\.\//, ""));
  };

  // Purpose: clean text and at least one real source, or the whole result is unusable.
  const purposeOk = checkText("purpose", raw.purpose);
  const purposeSources = validSources("purpose", raw.purpose.sources);
  if (!purposeSources.length) errors.push("purpose.sources: give 1 to 3 existing file paths");
  const purpose = { tr: raw.purpose.tr, en: raw.purpose.en, sources: purposeSources };

  const highlights = raw.highlights.flatMap((h, i) => {
    const okText = checkText(`highlights[${i}]`, h);
    const src = validSources(`highlights[${i}]`, h.sources);
    if (!okText || !src.length) {
      if (!src.length && okText) errors.push(`highlights[${i}].sources: give 1 to 3 existing file paths`);
      dropped.push(`highlight ${i + 1} (no valid source or invalid text)`);
      return [];
    }
    return [{ tr: h.tr, en: h.en, sources: src }];
  });
  if (highlights.length < 2) errors.push("highlights: give 2 to 5 items with existing source paths");

  const seenRead = new Set<string>();
  const readingOrder = raw.readingOrder.flatMap((r, i) => {
    const p = r.path.replace(/^\.\//, "");
    if (!ctx.paths.has(p)) {
      errors.push(`readingOrder[${i}].path: \`${safe(r.path)}\` is not a file of this repository`);
      dropped.push(`reading order item ${safe(r.path)} (no such file)`);
      return [];
    }
    if (seenRead.has(p)) return [];
    seenRead.add(p);
    if (!checkText(`readingOrder[${i}].reason`, r.reason)) {
      dropped.push(`reading order item ${p} (invalid reason)`);
      return [];
    }
    return [{ path: p, reason: { tr: r.reason.tr, en: r.reason.en } }];
  });
  if (readingOrder.length < 3) errors.push("readingOrder: give 4 to 8 existing files");

  const slugs = new Set(ctx.modules.map((m) => m.slug));
  const names = new Map<string, { name: LocalizedText; description: LocalizedText }>();
  raw.modules.forEach((m, i) => {
    if (!slugs.has(m.slug)) {
      errors.push(`modules[${i}].slug: "${safe(m.slug)}" is not one of the given modules`);
      return;
    }
    if (names.has(m.slug)) return;
    const tooLong = m.name.tr.length > NAME_MAX || m.name.en.length > NAME_MAX || m.description.tr.length > DESCRIPTION_MAX || m.description.en.length > DESCRIPTION_MAX;
    if (tooLong) errors.push(`modules[${i}] (${m.slug}): name at most ${NAME_MAX} and description at most ${DESCRIPTION_MAX} characters`);
    const okName = checkText(`modules[${i}].name`, m.name);
    const okDesc = checkText(`modules[${i}].description`, m.description);
    if (okName && okDesc && !tooLong) names.set(m.slug, { name: { tr: m.name.tr, en: m.name.en }, description: { tr: m.description.tr, en: m.description.en } });
  });
  for (const m of ctx.modules) if (!names.has(m.slug) && !raw.modules.some((x) => x.slug === m.slug)) errors.push(`modules: "${m.slug}" is missing`);

  if (!purposeOk || !purposeSources.length) return { value: null, errors, dropped };
  return { value: { purpose, highlights, readingOrder, names, moves: raw.moves.map((m) => ({ ...m, reason: FORBIDDEN.test(m.reason) ? "" : m.reason })) }, errors, dropped };
}

/** Applies valid moves; every file stays in exactly one module. Invalid moves are rejected with a reason. */
export function applyMoves(drafts: (ModuleDraft & { kind: "code" | "tests" | "other" })[], moves: { file: string; to: string; reason: string }[]) {
  const applied: { file: string; from: string; to: string; reason: string }[] = [];
  const rejected: string[] = [];
  const bySlug = new Map(drafts.map((d) => [d.slug, d]));
  for (const mv of moves.slice(0, MAX_MOVES)) {
    const from = drafts.find((d) => d.files.includes(mv.file));
    const to = bySlug.get(mv.to);
    const why =
      !from ? "file is in no module" : !to ? "target module does not exist" : from === to ? "already there" : from.kind === "tests" || to.kind === "tests" ? "tests module is fixed" : from.files.length <= 1 ? "would empty its module" : null;
    if (why) {
      rejected.push(`move ${mv.file} -> ${mv.to}: ${why}`);
      continue;
    }
    from!.files = from!.files.filter((f) => f !== mv.file);
    to!.files = [...to!.files, mv.file].sort();
    applied.push({ file: mv.file, from: from!.slug, to: to!.slug, reason: mv.reason });
  }
  return { applied, rejected };
}

export interface AnalysisRun {
  value: ValidatedAnalysis | null;
  model: string | null;
  calls: LlmCallRecord[];
  dropped: string[];
  /** Router error code when no call produced a usable result. */
  error: string | null;
}

/**
 * Runs the analyze chain (Hydrogen -> 3.5 Flash-Lite in the default config).
 * Call 1 analyses; when it has hard errors, call 2 repairs. The best result
 * is sanitized: items with errors are dropped, unnamed modules keep folder names.
 */
export async function runRepoAnalysis(router: ModelRouter, input: AnalysisPromptInput, ctx: AnalysisContext, opts: { requestId: string; snapshotId: string; signal?: AbortSignal }): Promise<AnalysisRun> {
  const system = analyzeSystem(input);
  const user = analyzeUserMessage(input);
  const messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: user }];
  const calls: LlmCallRecord[] = [];
  let best: { value: ValidatedAnalysis; errors: string[]; dropped: string[]; model: string } | null = null;
  let error: string | null = null;

  for (let attempt = 1; attempt <= MAX_ANALYSIS_CALLS; attempt++) {
    let text = "";
    let done: { model: string; usage: { inputTokens: number; outputTokens: number; thoughtTokens: number }; ms: number; msToFirstText: number | null } | null = null;
    let model = "";
    let skipped: { model: string; reason: string }[] = [];
    try {
      for await (const e of router.route("analyze", { system, messages, responseSchema: ANALYZE_SCHEMA as unknown as Record<string, unknown> }, { requestId: opts.requestId, snapshotId: opts.snapshotId, signal: opts.signal })) {
        if (e.type === "model") {
          model = e.model;
          skipped = e.skipped.map((x) => ({ model: x.model, reason: x.reason }));
        }
        if (e.type === "text") text += e.text;
        if (e.type === "done") done = e;
      }
    } catch (err) {
      if (err instanceof RouterError && err.code === "ABORTED") throw err;
      error = err instanceof RouterError ? err.code : "LLM_FAILED";
      calls.push({ model: model || "none", attempt, purpose: attempt === 1 ? "analyze" : "repair", ms: 0, msToFirstText: null, inputTokens: 0, outputTokens: 0, thoughtTokens: 0, outcome: "error", errors: [error], skipped });
      break;
    }
    const v = validateAnalysis(text, ctx);
    calls.push({
      model: done?.model ?? model,
      attempt,
      purpose: attempt === 1 ? "analyze" : "repair",
      ms: done?.ms ?? 0,
      msToFirstText: done?.msToFirstText ?? null,
      inputTokens: done?.usage.inputTokens ?? 0,
      outputTokens: done?.usage.outputTokens ?? 0,
      thoughtTokens: done?.usage.thoughtTokens ?? 0,
      outcome: v.errors.length === 0 && v.value ? "valid" : "invalid",
      errors: v.errors.slice(0, 20),
      skipped,
    });
    if (v.value && (!best || v.errors.length <= best.errors.length)) best = { value: v.value, errors: v.errors, dropped: v.dropped, model: done?.model ?? model };
    if (v.value && v.errors.length === 0) break;
    if (attempt < MAX_ANALYSIS_CALLS) messages.push({ role: "assistant", content: text.slice(0, 40_000) }, { role: "user", content: repairMessage(v.errors) });
  }

  if (!best) return { value: null, model: null, calls, dropped: [], error: error ?? "INVALID_OUTPUT" };
  return { value: best.value, model: best.model, calls, dropped: [...best.dropped, ...best.errors.map((e) => `after ${calls.length} call(s): ${e}`)], error: null };
}

export { ANALYZE_PROMPT_VERSION };

/** `a/b.ts`, `src/router/`, `index.ts`: backticked tokens that look like paths (a slash or a file extension). */
export function backtickedPaths(s: string): string[] {
  return [...s.matchAll(/`([^`\s]+)`/g)]
    .map((m) => m[1]!.replace(/^\.\//, "").replace(/[.,:;)]+$/, ""))
    .filter((t) => !/[()=<>{}[\]'"]/.test(t))
    .filter((t) => t.includes("/") || /^[\w.-]+\.(?:[cm]?[jt]sx?|py|json|toml|md|rst|cfg|txt|ya?ml|html|css)$/.test(t));
}

function directoriesOf(paths: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const p of paths) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) out.add(parts.slice(0, i).join("/"));
  }
  return out;
}

export type { RepoAnalysis };
