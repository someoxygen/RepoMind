import { describe, expect, it } from "vitest";
import { GeminiProvider, LlmError, type LlmStreamEvent, classifyGeminiError, geminiRequestBody } from "@/infrastructure/llm";

/** SSE body in the shape measured against the real API on 2026-12-27 (docs/stage-3b/llm-probe.json). */
function sse(events: [string, unknown][]): string {
  return events.map(([name, data]) => `event: ${name}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`).join("");
}

const okStream = sse([
  ["interaction.created", { interaction: { status: "in_progress", model: "gemini-3.5-flash-lite", object: "interaction" } }],
  ["interaction.status_update", { status: "in_progress" }],
  ["step.start", { index: 0, step: { type: "thought" } }],
  ["step.delta", { index: 0, delta: { type: "thought_signature", signature: "sig" } }],
  ["step.stop", { index: 0 }],
  ["step.start", { index: 1, step: { type: "model_output" } }],
  ["step.delta", { index: 1, delta: { type: "text", text: "One, two" } }],
  ["step.delta", { index: 1, delta: { type: "text", text: ", three." } }],
  ["step.stop", { index: 1 }],
  ["interaction.completed", { interaction: { status: "completed", model: "gemini-3.5-flash-lite", usage: { total_input_tokens: 31, total_output_tokens: 18, total_thought_tokens: 5, total_tokens: 54 } } }],
  ["done", "[DONE]"],
]);

function fakeFetch(body: string, status = 200, chunk = 7) {
  const sent: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    // Split into small pieces so events straddle chunk boundaries.
    const bytes = new TextEncoder().encode(body);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk));
        c.close();
      },
    });
    return new Response(stream, { status, headers: { "content-type": status === 200 ? "text/event-stream" : "application/json" } });
  }) as unknown as typeof fetch;
  return { impl, sent };
}

async function run(provider: GeminiProvider, extra: Partial<Parameters<GeminiProvider["stream"]>[0]> = {}) {
  const out: LlmStreamEvent[] = [];
  for await (const e of provider.stream({ model: "gemini-3.5-flash-lite", system: "sys", messages: [{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }, { role: "user", content: "q2" }], maxOutputTokens: 100, ...extra })) out.push(e);
  return out;
}

describe("Gemini request body (plan §3.2: stateless)", () => {
  it("always sends store:false, never previous_interaction_id, and the whole conversation", async () => {
    const { impl, sent } = fakeFetch(okStream);
    await run(new GeminiProvider({ apiKey: "test-key", fetch: impl }), { thinkingLevel: "low" });
    const body = JSON.parse(sent[0]!.init.body as string);
    expect(body.store).toBe(false);
    expect(body).not.toHaveProperty("previous_interaction_id");
    expect(JSON.stringify(body)).not.toContain("previous_interaction_id");
    expect(body.stream).toBe(true);
    expect(body.input).toEqual([
      { type: "user_input", content: [{ type: "text", text: "q1" }] },
      { type: "model_output", content: [{ type: "text", text: "a1" }] },
      { type: "user_input", content: [{ type: "text", text: "q2" }] },
    ]);
    expect(body.generation_config).toEqual({ max_output_tokens: 100, thinking_summaries: "none", thinking_level: "low" });
    expect(sent[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect((sent[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key");
  });

  it("keeps store:false for structured output too", () => {
    const b = geminiRequestBody({ model: "gemini-3.1-flash-lite", system: "s", messages: [{ role: "user", content: "x" }], maxOutputTokens: 50, responseSchema: { type: "object" } });
    expect(b.store).toBe(false);
    expect(b.response_format).toEqual({ type: "text", mime_type: "application/json", schema: { type: "object" } });
    expect(b).not.toHaveProperty("previous_interaction_id");
  });
});

describe("Gemini stream parsing", () => {
  it("yields only answer text (no thoughts) and the usage including thinking tokens", async () => {
    const out = await run(new GeminiProvider({ apiKey: "k", fetch: fakeFetch(okStream).impl }));
    expect(out.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("")).toBe("One, two, three.");
    expect(out.at(-1)).toEqual({ type: "done", status: "completed", model: "gemini-3.5-flash-lite", usage: { inputTokens: 31, outputTokens: 18, thoughtTokens: 5 } });
  });

  it("reports 'incomplete' when the output limit is spent on thinking (measured on Hydrogen)", async () => {
    const body = sse([
      ["interaction.created", { interaction: { status: "in_progress", model: "gemini-4-hydrogen" } }],
      ["interaction.completed", { interaction: { status: "incomplete", model: "gemini-4-hydrogen", usage: { total_input_tokens: 68, total_output_tokens: 0, total_thought_tokens: 24 } } }],
      ["done", "[DONE]"],
    ]);
    const out = await run(new GeminiProvider({ apiKey: "k", fetch: fakeFetch(body).impl }));
    expect(out).toEqual([{ type: "done", status: "incomplete", model: "gemini-4-hydrogen", usage: { inputTokens: 68, outputTokens: 0, thoughtTokens: 24 } }]);
  });

  it("an SSE error event becomes a typed error; a stream that stops early is 'unavailable'", async () => {
    const withError = sse([["step.delta", { delta: { type: "text", text: "partial" } }], ["error", { error: { code: "service_unavailable", message: "x" } }]]);
    const p = new GeminiProvider({ apiKey: "k", fetch: fakeFetch(withError).impl });
    await expect(run(p)).rejects.toMatchObject({ kind: "unavailable", code: "service_unavailable" });
    const cut = sse([["step.delta", { delta: { type: "text", text: "partial" } }]]);
    await expect(run(new GeminiProvider({ apiKey: "k", fetch: fakeFetch(cut).impl }))).rejects.toMatchObject({ kind: "unavailable", code: "stream_ended_early" });
  });

  it.each([
    [429, "rate_limit_exceeded", "rate_limited"],
    [429, "quota_exceeded", "quota_exceeded"],
    [429, "too_many_requests", "too_many_requests"],
    [429, null, "rate_limited_uncoded"],
    [503, "service_unavailable", "unavailable"],
    [504, "deadline_exceeded", "timeout"],
    [400, "invalid_request", "invalid_request"],
    [401, "authentication", "auth"],
    [403, "permission_denied", "auth"],
    [200, "safety", "safety"],
    [200, "prohibited_content", "safety"],
  ])("HTTP %s code %s -> %s", async (status, code, kind) => {
    expect(classifyGeminiError(status, code)).toBe(kind);
    if (status !== 200) {
      const body = code ? JSON.stringify({ error: { code, message: "secret detail" } }) : "{}";
      const err = await run(new GeminiProvider({ apiKey: "k", fetch: fakeFetch(body, status).impl })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LlmError);
      expect((err as LlmError).kind).toBe(kind);
      expect((err as LlmError).message).not.toContain("secret detail"); // provider messages are not kept
    }
  });
});
