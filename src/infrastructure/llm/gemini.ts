import { LlmError, type LlmErrorKind, type LlmProvider, type LlmRequest, type LlmStreamEvent } from "./types";

/**
 * Gemini through the Interactions API (plan §3.2), streamed over SSE.
 *
 * Stateless by contract: every request sends `store: false` and the whole
 * conversation; `previous_interaction_id` is never sent (a unit test checks
 * the outgoing body). With store=false the API returns no interaction id.
 *
 * Measured on 2026-12-27 (docs/stage-3b/README.md):
 *  - events: interaction.created, interaction.status_update, step.start
 *    (thought, model_output), step.delta (thought_signature, text),
 *    step.stop, interaction.completed (usage), done ([DONE]);
 *  - usage: total_input_tokens, total_output_tokens, total_thought_tokens;
 *  - thinking tokens count against max_output_tokens: with a limit of 24,
 *    gemini-4-hydrogen spent all 24 on thinking and returned status
 *    "incomplete" with no text;
 *  - gemini-4-hydrogen took ~107 s to the first text on the free tier,
 *    with high and with low thinking alike.
 * Error envelope (docs): {"error":{"code":"snake_case","message":"..."}};
 * SSE errors arrive as an `error` event with the same object.
 */
export const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

/** Documented "generation blocked" codes: never fall back, the input must change. */
const BLOCKED = new Set(["safety", "recitation", "language", "prohibited_content", "spii", "blocklist", "content_blocked", "image_safety", "image_prohibited_content"]);

export function classifyGeminiError(status: number | null, code: string | null): LlmErrorKind {
  if (code && BLOCKED.has(code)) return "safety";
  if (code === "rate_limit_exceeded") return "rate_limited";
  if (code === "quota_exceeded") return "quota_exceeded";
  if (code === "too_many_requests") return "too_many_requests";
  if (code === "deadline_exceeded" || status === 504) return "timeout";
  if (code === "service_unavailable" || code === "api_error" || status === 503 || status === 500) return "unavailable";
  if (code === "cancelled") return "aborted";
  if (status === 429) return "rate_limited_uncoded";
  if (status === 401 || status === 403 || status === 402) return "auth";
  if (status === 400 || status === 404 || status === 416) return "invalid_request";
  return "other";
}

export interface GeminiOptions {
  apiKey: string;
  fetch?: typeof fetch;
  url?: string;
}

/** Request body for one call; exported for the request-body test. */
export function geminiRequestBody(request: LlmRequest): Record<string, unknown> {
  return {
    model: request.model,
    system_instruction: request.system,
    input: request.messages.map((m) => ({ type: m.role === "user" ? "user_input" : "model_output", content: [{ type: "text", text: m.content }] })),
    stream: true,
    store: false,
    generation_config: {
      max_output_tokens: request.maxOutputTokens,
      thinking_summaries: "none",
      ...(request.thinkingLevel ? { thinking_level: request.thinkingLevel } : {}),
    },
    ...(request.responseSchema ? { response_format: { type: "text", mime_type: "application/json", schema: request.responseSchema } } : {}),
  };
}

export class GeminiProvider implements LlmProvider {
  readonly id = "gemini";
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly options: GeminiOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.options.url ?? GEMINI_INTERACTIONS_URL, {
        method: "POST",
        headers: { "x-goog-api-key": this.options.apiKey, "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(geminiRequestBody(request)),
        redirect: "error",
        signal: request.signal,
      });
    } catch (error) {
      if (request.signal?.aborted) throw new LlmError("aborted", null, null);
      throw new LlmError("unavailable", null, error instanceof Error ? error.name : null);
    }
    if (!res.ok || !res.body) {
      const code = await res
        .json()
        .then((j: { error?: { code?: unknown } }) => (typeof j?.error?.code === "string" ? j.error.code : null))
        .catch(() => null);
      throw new LlmError(classifyGeminiError(res.status, code), res.status, code);
    }

    let usage = { inputTokens: 0, outputTokens: 0, thoughtTokens: 0 };
    let status: "completed" | "incomplete" = "completed";
    let model = request.model;
    let finished = false;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value.replace(/\r\n/g, "\n");
        let cut: number;
        while ((cut = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const name = /^event: ?(.*)$/m.exec(block)?.[1]?.trim();
          const data = block
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (!data || data === "[DONE]") continue;
          let j: GeminiEvent;
          try {
            j = JSON.parse(data) as GeminiEvent;
          } catch {
            continue;
          }
          const type = name ?? j.event_type;
          if (type === "error" || j.error) {
            const code = typeof j.error?.code === "string" ? j.error.code : null;
            throw new LlmError(classifyGeminiError(null, code), null, code);
          }
          if (j.interaction?.model) model = j.interaction.model;
          if (j.delta?.type === "text" && j.delta.text) yield { type: "text", text: j.delta.text };
          if (type === "interaction.completed" || j.interaction?.status === "completed" || j.interaction?.status === "incomplete" || j.interaction?.status === "failed") {
            const it = j.interaction!;
            if (it.usage) usage = { inputTokens: it.usage.total_input_tokens ?? 0, outputTokens: it.usage.total_output_tokens ?? 0, thoughtTokens: it.usage.total_thought_tokens ?? 0 };
            if (it.status === "failed") {
              const code = typeof it.errors?.[0]?.code === "string" ? (it.errors[0].code.split("/").pop() ?? null) : null;
              throw new LlmError(classifyGeminiError(null, code), null, code);
            }
            if (it.status === "incomplete") status = "incomplete";
            if (type === "interaction.completed") finished = true;
          }
        }
      }
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (request.signal?.aborted) throw new LlmError("aborted", null, null);
      throw new LlmError("unavailable", null, error instanceof Error ? error.name : null);
    } finally {
      reader.releaseLock();
    }
    if (!finished && status === "completed") throw new LlmError("unavailable", null, "stream_ended_early");
    yield { type: "done", usage, status, model };
  }
}

interface GeminiEvent {
  event_type?: string;
  interaction?: {
    model?: string;
    status?: string;
    usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
    errors?: { code?: string }[];
  };
  delta?: { type?: string; text?: string };
  error?: { code?: unknown };
}
