/** Boundary to any text-generation API. Modules never use this directly; they go through ModelRouter. */

/** judge: Stage 5 eval judge only (never a live request). */
export type LlmTask = "answer" | "analyze" | "expand" | "judge";

export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh";

export interface LlmRequest {
  model: string;
  system: string;
  messages: LlmMessage[];
  /** Includes thinking tokens on Gemini (measured, docs/stage-3b/README.md). */
  maxOutputTokens: number;
  thinkingLevel?: ThinkingLevel;
  /** JSON schema for structured output; undefined for free text. */
  responseSchema?: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  /** Thinking tokens (billed, count against maxOutputTokens). */
  thoughtTokens: number;
}

export type LlmStreamEvent =
  | { type: "text"; text: string }
  /** `incomplete`: the output limit was reached (possibly during thinking). */
  | { type: "done"; usage: LlmUsage; status: "completed" | "incomplete"; model: string };

/**
 * Normalized provider failure. `kind` decides what the router does:
 * fall back (rate/quota/unavailable/timeout) or stop (invalid/auth/safety).
 */
export type LlmErrorKind =
  | "rate_limited" // 429 rate_limit_exceeded: per-minute limit
  | "too_many_requests" // 429 too_many_requests: short burst
  | "quota_exceeded" // 429 quota_exceeded: daily quota
  | "rate_limited_uncoded" // 429 without a known code (probe rule)
  | "unavailable" // 500/503
  | "timeout" // 504 or our own first-text deadline
  | "invalid_request" // 400/404/416
  | "auth" // 401/403/402
  | "safety" // generation blocked
  | "aborted" // the caller cancelled
  | "other";

export class LlmError extends Error {
  constructor(
    readonly kind: LlmErrorKind,
    readonly status: number | null,
    /** Provider error code (snake_case), never the provider's message text. */
    readonly code: string | null,
  ) {
    super(`llm ${kind}${code ? ` (${code})` : ""}${status ? ` http ${status}` : ""}`);
    this.name = "LlmError";
  }
}

export interface LlmProvider {
  readonly id: string;
  stream(request: LlmRequest): AsyncIterable<LlmStreamEvent>;
}
