import { type ModelRouter, RouterError } from "@/infrastructure/llm";
import { EXPAND_SCHEMA, EXPAND_SYSTEM, expandUserMessage } from "./prompts/expand.v1";

export interface Expansion {
  terms: string[];
  model: string | null;
  tokens: number;
  ms: number;
  /** Why no terms came back (quota, error); the search runs without them. */
  skipped?: string;
}

const TERM = /^[\p{L}\p{N}_$.\-/ ]{2,40}$/u;

/**
 * Asks the expand chain for English search terms. Never fails the question:
 * any quota or provider problem returns no terms (plan §9: expansion is optional).
 */
export async function expandQuery(router: ModelRouter, question: string, ctx: { requestId: string; signal?: AbortSignal; deadlineAt?: Date }): Promise<Expansion> {
  const started = performance.now();
  let text = "";
  let model: string | null = null;
  let tokens = 0;
  try {
    for await (const e of router.route("expand", { system: EXPAND_SYSTEM, messages: [{ role: "user", content: expandUserMessage(question) }], maxOutputTokens: 200, responseSchema: EXPAND_SCHEMA as unknown as Record<string, unknown> }, ctx)) {
      if (e.type === "text") text += e.text;
      if (e.type === "done") {
        model = e.model;
        tokens = e.usage.inputTokens + e.usage.outputTokens + e.usage.thoughtTokens;
      }
    }
  } catch (error) {
    if (error instanceof RouterError && error.code === "ABORTED") throw error;
    return { terms: [], model, tokens, ms: Math.round(performance.now() - started), skipped: error instanceof RouterError ? error.code : "error" };
  }
  return { terms: parseTerms(text), model, tokens, ms: Math.round(performance.now() - started) };
}

export function parseTerms(text: string): string[] {
  try {
    const j = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")) as { terms?: unknown };
    if (!Array.isArray(j.terms)) return [];
    return [...new Set(j.terms.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter((t) => TERM.test(t)))].slice(0, 8);
  } catch {
    return [];
  }
}
