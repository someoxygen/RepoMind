/** Boundary to any text-generation API. Modules never use this directly; they go through ModelRouter (Stage 3). */

export type LlmTask = "answer" | "analyze" | "expand";

export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  model: string;
  system: string;
  messages: LlmMessage[];
  maxOutputTokens: number;
  /** JSON schema for structured output; undefined for free text. */
  responseSchema?: Record<string, unknown>;
  signal?: AbortSignal;
}

export type LlmStreamEvent =
  | { type: "text"; text: string }
  | { type: "done"; usage: { inputTokens: number; outputTokens: number } };

export interface LlmProvider {
  readonly id: string;
  stream(request: LlmRequest): AsyncIterable<LlmStreamEvent>;
}
