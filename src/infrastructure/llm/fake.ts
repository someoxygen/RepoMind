import type { LlmProvider, LlmRequest, LlmStreamEvent } from "./types";

/**
 * Deterministic, network-free LLM used in dev and CI (APP_PROFILE=fake).
 * Its output is clearly labelled as fake so it can never pass for a real answer.
 */
export class FakeLlmProvider implements LlmProvider {
  readonly id = "fake";
  readonly calls: LlmRequest[] = [];

  constructor(private readonly reply = "[fake] This is a placeholder answer from the fake LLM provider.") {}

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    this.calls.push(request);
    const words = this.reply.split(/(?<= )/);
    for (const word of words) {
      if (request.signal?.aborted) return;
      yield { type: "text", text: word };
    }
    const inputTokens = Math.ceil(
      (request.system.length + request.messages.reduce((n, m) => n + m.content.length, 0)) / 4,
    );
    yield { type: "done", usage: { inputTokens, outputTokens: Math.ceil(this.reply.length / 4) } };
  }
}
