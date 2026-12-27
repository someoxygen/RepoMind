import { sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";
import { estimateTokens } from "@/infrastructure/embeddings";
import type { ContextChunk } from "@/modules/search";

/**
 * Setting defaults for answer.v3 (Stage 4 follow-up). When code in the context
 * reads an option or setting (`config.transitional.legacyInterceptorReqResOrdering`,
 * `options.strict`, `settings.getbool("ROBOTSTXT_OBEY")`) but the place where
 * its value is assigned is not in the context, the model used to guess the
 * default. Here the names are collected from the context and the chunks that
 * assign them (`name: value` in an object, `NAME = value` in a settings file,
 * `name = value` as a parameter default) are added from the same snapshot.
 * Generic by design: no repository- or library-specific rules.
 */

/** Objects whose fields are options or settings. */
const HOLDERS = "(?:config|options|opts|settings|defaults|transitional|cfg|conf|params|init)";
const JS_READ = new RegExp(`\\b${HOLDERS}(?:\\??\\.[A-Za-z_$][\\w$]*)*\\??\\.([A-Za-z_$][\\w$]{3,})\\b(?!\\s*\\()`, "g");
const JS_DESTRUCTURE = new RegExp(`\\{([^{}]{1,300})\\}\\s*=\\s*(?:this\\.)?${HOLDERS}\\b`, "g");
const PY_READ = /\bsettings\s*(?:\.\s*get\w*\s*\(\s*|\[\s*)["']([A-Z][A-Z0-9_]{2,})["']/g;
/** Field and method names that are never settings (noise from `config.headers.forEach`). */
const NOT_SETTINGS = new Set(["length", "prototype", "constructor", "toString", "valueOf", "hasOwnProperty", "then", "catch", "call", "apply", "bind", "keys", "values", "entries", "push", "default"]);

export const MAX_SETTING_NAMES = 4;
export const MAX_DEFAULT_CHUNKS = 4;
export const MAX_DEFAULT_CHUNKS_PER_NAME = 2;
export const DEFAULTS_BUDGET_TOKENS = 1_600;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Names of options/settings read in `content`, in order of first appearance. */
export function settingReads(content: string): string[] {
  const out: string[] = [];
  const add = (n: string | undefined) => {
    if (n && !NOT_SETTINGS.has(n) && !out.includes(n)) out.push(n);
  };
  for (const m of content.matchAll(JS_READ)) add(m[1]);
  for (const m of content.matchAll(JS_DESTRUCTURE)) {
    for (const part of m[1]!.split(",")) {
      const name = part.trim().replace(/^\.\.\./, "").split(/[:=\s]/)[0];
      if (name && /^[A-Za-z_$][\w$]{3,}$/.test(name) && !part.trim().startsWith("...")) add(name);
    }
  }
  for (const m of content.matchAll(PY_READ)) add(m[1]);
  return out;
}

/**
 * A value a default can be: a literal (true/false/None/null, a number, a
 * string, a list or object), a function, or an arrow function. Not a call
 * or an identifier: `name: validators.boolean(...)` and
 * `const name = config.x && config.x.name` do not show the value.
 */
const VALUE = String.raw`(?:true|false|True|False|None|null|undefined|-?\d|['"\`]|\[|\{|function\b|async\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)`;

/**
 * A line that assigns `name` a value: object field (`name: true`, `'NAME': 1`),
 * module or class constant (`NAME = False`), parameter or destructuring
 * default (`name = true`), or a fallback (`name ?? true`, `name || 8`).
 * Type annotations (`name?: boolean`), comparisons (`name == x`) and
 * assignments of calls or other variables are not.
 */
export function assignsPattern(name: string): RegExp {
  const n = escape(name);
  return new RegExp(`(?:^|[\\s,{(])['"]?${n}['"]?\\s*(?::(?!:)|=(?![=>])|\\?\\?|\\|\\|)\\s*${VALUE}`, "m");
}

/** Words of a setting name: legacyInterceptorReqResOrdering -> legacy, interceptor, req, res, ordering. */
export function nameWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_]+/).map((w) => w.toLowerCase()).filter((w) => w.length >= 3);
}

/**
 * Rank: a branch depends on the name (it is read in a condition, or the local
 * it is stored in is), then word overlap with the question (4-letter prefixes,
 * so "order" matches "Ordering" and "robots" matches "ROBOTSTXT").
 */
export function rankSettings(chunks: readonly { content: string }[], question: string): string[] {
  const q = question.toLowerCase();
  const qWords = new Set((q.match(/[a-z0-9]{4,}/g) ?? []).map((w) => w.slice(0, 4)));
  const scored = new Map<string, { score: number; order: number }>();
  let order = 0;
  for (const c of chunks) {
    const lines = c.content.split("\n");
    for (const name of settingReads(c.content)) {
      const i = lines.findIndex((l) => l.includes(name));
      const near = lines.slice(Math.max(0, i), i + 3).join(" ");
      const local = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/.exec(lines[i] ?? "")?.[1] ?? /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i] ?? "")?.[1];
      const branch = /\bif\b|\?|&&|\|\||===|!==|\bnot\b|\bor\b|\band\b/.test(near) || (!!local && new RegExp(`if\\s*\\(\\s*!?${escape(local)}\\b`).test(c.content));
      const overlap = nameWords(name).filter((w) => qWords.has(w.slice(0, 4)) || q.includes(w)).length;
      const score = (branch ? 2 : 0) + Math.min(overlap, 3) * 2;
      const prev = scored.get(name);
      if (!prev) scored.set(name, { score, order: order++ });
      else if (score > prev.score) prev.score = score;
    }
  }
  // Only the best tier (and names within one point of it): the question's own setting, not every field read nearby.
  const best = Math.max(0, ...[...scored.values()].map((v) => v.score));
  return [...scored].filter(([, v]) => v.score > 0 && v.score >= best - 1).sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order).map(([n]) => n);
}

/** True when the context already shows a value for `name`. */
export function definedIn(chunks: readonly { content: string }[], name: string): boolean {
  const p = assignsPattern(name);
  return chunks.some((c) => c.content.split("\n").some((line) => p.test(line) && !/^\s*(\/\/|#|\*)/.test(line) && !new RegExp(`${escape(name)}\\?:`).test(line)));
}

export interface DefaultChunk extends ContextChunk {
  /** Setting names this chunk assigns. */
  defines: string[];
}

/**
 * Chunks that assign the settings read in `context` and are not already in it.
 * Only source and config files (never docs or tests: a default has to come
 * from the code); files named like defaults/settings/config come first.
 */
export async function settingDefaults(db: Database, snapshotId: string, context: readonly ContextChunk[], question: string, kindOf: (path: string) => string): Promise<{ names: string[]; chunks: DefaultChunk[] }> {
  const isCode = (p: string) => kindOf(p) === "source" || kindOf(p) === "config";
  const code = context.filter((c) => isCode(c.path));
  // "Already defined" counts only code: a docs example (`name: false`) is not the default.
  const picked = rankSettings(code, question).filter((n) => !definedIn(code, n)).slice(0, MAX_SETTING_NAMES);
  const inContext = new Set(context.map((c) => c.chunkId));
  const out: DefaultChunk[] = [];
  let tokens = 0;
  for (const name of picked) {
    if (out.length >= MAX_DEFAULT_CHUNKS) break;
    const already = out.find((c) => definedIn([c], name));
    if (already) {
      already.defines.push(name);
      continue;
    }
    // Postgres regex: the same shape as assignsPattern, line-anchored with (^|\n).
    const n = escape(name);
    const pg = `(^|\\n)[^\\n]*(^|[[:space:],{(])['"]?${n}['"]?[[:space:]]*(:[^:]|=[^=>]|\\?\\?|\\|\\|)`;
    const rows = await db.execute<{ id: string; file_id: string; path: string; start_line: number; end_line: number; symbol_name: string | null; content: string }>(sql`
      SELECT c.id, c.file_id, f.path, c.start_line, c.end_line, c.symbol_name, c.content
        FROM chunks c JOIN files f ON f.id = c.file_id
       WHERE c.snapshot_id = ${snapshotId} AND c.content ~ ${pg}
       ORDER BY (f.path ~* '(default|setting|config)') DESC, length(c.content), f.path, c.start_line
       LIMIT 12`);
    let taken = 0;
    for (const r of rows) {
      if (taken >= MAX_DEFAULT_CHUNKS_PER_NAME || out.length >= MAX_DEFAULT_CHUNKS) break;
      if (inContext.has(r.id) || out.some((c) => c.chunkId === r.id) || !isCode(r.path)) continue;
      if (!definedIn([r], name)) continue; // the SQL is a coarse filter; the JS check rules out type annotations and comments
      const t = estimateTokens([r.content]);
      if (tokens + t > DEFAULTS_BUDGET_TOKENS) continue;
      tokens += t;
      taken++;
      out.push({ chunkId: r.id, fileId: r.file_id, path: r.path, startLine: r.start_line, endLine: r.end_line, symbol: r.symbol_name, content: r.content, tokens: t, reason: "neighbor", fileRank: Number.MAX_SAFE_INTEGER, defines: [name] });
    }
  }
  return { names: picked, chunks: out };
}
