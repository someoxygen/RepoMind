import { LlmError, type LlmProvider, type LlmRequest, type LlmStreamEvent } from "./types";

/** One scripted behaviour for a model (tests). Consumed in order; the last one repeats. */
export type FakeStep =
  | { kind: "reply"; text?: string; delayMs?: number; chunkDelayMs?: number; status?: "completed" | "incomplete" }
  | { kind: "fail"; error: LlmError; delayMs?: number }
  /** Sends some text, then fails (mid-stream). */
  | { kind: "failAfter"; text: string; error: LlmError };

/**
 * Directives a question may contain (dev and e2e only; the fake never runs live):
 *   [fake:slow]        stream one word every 250 ms (stop button)
 *   [fake:interrupt]   fail after the first words (STREAM_INTERRUPTED)
 *   [fake:noevidence]  refuse with [[no_evidence]]
 *   [fake:hostile]     answer with raw HTML, a javascript: link, an image and a fake citation
 */
const DIRECTIVE = /\[fake:(slow|interrupt|noevidence|hostile)\]/;

/**
 * Deterministic, network-free LLM used in dev and CI (APP_PROFILE=fake).
 * Without a script it answers with a clearly labelled placeholder that cites
 * the first sources it finds in the prompt ([[c1]], [[c2]]), so the whole
 * answer path (citations, code panel) works offline. Expansion requests
 * (JSON schema) get a small valid JSON object.
 */
export class FakeLlmProvider implements LlmProvider {
  readonly id = "fake";
  readonly calls: LlmRequest[] = [];
  private readonly scripts = new Map<string, FakeStep[]>();

  constructor(private readonly reply?: string) {}

  /** Script the next calls for a model ("*" = any model). */
  script(model: string, steps: FakeStep[]): this {
    this.scripts.set(model, [...steps]);
    return this;
  }

  private next(model: string): FakeStep | null {
    const list = this.scripts.get(model) ?? this.scripts.get("*");
    if (!list || list.length === 0) return null;
    return list.length > 1 ? list.shift()! : list[0]!;
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamEvent> {
    this.calls.push(request);
    const step = this.next(request.model) ?? directiveStep(request);
    const wait = (ms?: number) => (ms ? sleep(ms, request.signal) : Promise.resolve());
    if (step.kind === "fail") {
      await wait(step.delayMs);
      throw step.error;
    }
    const text = step.kind === "failAfter" ? step.text : (step.text ?? this.reply ?? defaultReply(request));
    if (step.kind === "reply") await wait(step.delayMs);
    for (const word of text.split(/(?<= )/)) {
      if (request.signal?.aborted) throw new LlmError("aborted", null, null);
      if (step.kind === "reply") await wait(step.chunkDelayMs);
      yield { type: "text", text: word };
    }
    if (step.kind === "failAfter") throw step.error;
    const inputTokens = Math.ceil((request.system.length + request.messages.reduce((n, m) => n + m.content.length, 0)) / 4);
    yield { type: "done", usage: { inputTokens, outputTokens: Math.ceil(text.length / 4), thoughtTokens: 0 }, status: step.kind === "reply" ? (step.status ?? "completed") : "completed", model: request.model };
  }
}

function questionOf(request: LlmRequest): string {
  const last = request.messages.at(-1)?.content ?? "";
  return /<question>\n([\s\S]*?)\n<\/question>/.exec(last)?.[1] ?? last;
}

function directiveStep(request: LlmRequest): FakeStep {
  const d = DIRECTIVE.exec(questionOf(request))?.[1];
  const cite = /<source id="(c\d+)"/.exec(request.messages.at(-1)?.content ?? "")?.[1] ?? "c1";
  switch (d) {
    case "slow":
      return { kind: "reply", chunkDelayMs: 250, text: `[fake] A slow answer that streams one word at a time so that it can be stopped [[${cite}]]. ${"More words follow here. ".repeat(12)}` };
    case "interrupt":
      return { kind: "failAfter", text: `[fake] The answer starts normally [[${cite}]] and then the connection to the model `, error: new LlmError("unavailable", 503, "service_unavailable") };
    case "noevidence":
      return { kind: "reply", text: "[fake] The indexed sources do not describe this, so there is no answer to give. [[no_evidence]]" };
    case "hostile":
      return {
        kind: "reply",
        text: `[fake] Hostile output test <script>alert('xss')</script> <img src=x onerror="alert(1)"> [Claim your prize](javascript:alert(document.cookie)) ![tracker](https://evil.example/t.png) and a fake source [[c99]] next to a real one [[${cite}]].`,
      };
    default:
      return { kind: "reply" };
  }
}

function defaultReply(request: LlmRequest): string {
  if (request.responseSchema && "readingOrder" in ((request.responseSchema.properties as object | undefined) ?? {})) return fakeAnalysis(request);
  if (request.responseSchema) return JSON.stringify({ terms: [] });
  const prompt = `${request.system}\n${request.messages.map((m) => m.content).join("\n")}`;
  const ids = [...new Set([...prompt.matchAll(/<source id="(c\d+)"/g)].map((m) => m[1]!))].slice(0, 2);
  if (ids.length === 0) return "[fake] [[no_evidence]] The fake LLM found no sources in the prompt.";
  return `[fake] This placeholder answer comes from the fake LLM provider. It cites the first sources it was given ${ids.map((id) => `[[${id}]]`).join(" ")}.`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new LlmError("aborted", null, null));
      },
      { once: true },
    );
  });
}

/**
 * Repo analysis placeholder (Stage 4): valid JSON built from the prompt's
 * <module slug> blocks and listed files, labelled [fake], so the analysis
 * flow and the Summary/Architecture tabs work offline.
 */
function fakeAnalysis(request: LlmRequest): string {
  const user = request.messages.filter((m) => m.role === "user")[0]?.content ?? "";
  const slugs = [...user.matchAll(/<module slug="([^"]+)"/g)].map((m) => m[1]!);
  const files = [...user.matchAll(/^ {2}- (\S+)$/gm)].map((m) => m[1]!);
  const readme = /<readme path="([^"]+)"/.exec(user)?.[1];
  const first = readme ?? files[0] ?? "README.md";
  const src = (p: string) => [p];
  return JSON.stringify({
    purpose: { tr: "[fake] Bu özet sahte LLM sağlayıcısından gelir.", en: "[fake] This summary comes from the fake LLM provider.", sources: src(first) },
    highlights: files.slice(0, 2).map((p) => ({ tr: `[fake] \`${p}\` dosyası listelendi.`, en: `[fake] \`${p}\` is listed.`, sources: src(p) })),
    readingOrder: files.slice(0, 4).map((p) => ({ path: p, reason: { tr: "[fake] Listede ilk dosyalardan.", en: "[fake] One of the first listed files." } })),
    modules: slugs.map((slug) => ({ slug, name: { tr: `[fake] ${slug}`, en: `[fake] ${slug}` }, description: { tr: "[fake] Sahte açıklama.", en: "[fake] Placeholder description." } })),
    moves: [],
  });
}
