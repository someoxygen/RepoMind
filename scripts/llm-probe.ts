import { sql } from "drizzle-orm";
import { env } from "@/infrastructure/config";
import { createDb, usageEvents } from "@/infrastructure/db";
import { type CounterKey, commitQuota, minuteStart, pacificDayStart, reserveQuota } from "@/modules/usage";

/**
 * Stage 3B, step 2: one small real Interactions API call per model (plus one
 * with a tiny output limit), raw fetch, so the real wire format is visible.
 * Checks: model id echoed back, SSE event names, store=false accepted (and
 * the interaction cannot be fetched afterwards), usage fields, and whether
 * thinking tokens count against max_output_tokens.
 * Prints shapes, counts and statuses only; never the key.
 * Usage: pnpm llm:probe [--models a,b] [--no-small] [--thinking minimal|low|medium|high]
 */
const BASE = "https://generativelanguage.googleapis.com/v1beta/interactions";

interface Case {
  model: string;
  label: string;
  maxOutputTokens: number;
  thinkingLevel?: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const config = env();
  const key = config.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is empty in .env");
  const i = args.indexOf("--models");
  const models = i >= 0 ? args[i + 1]!.split(",") : ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
  const limits: Record<string, { rpm: number; rpd: number; tpm: number }> = {
    "gemini-4-hydrogen": { rpm: config.QUOTA_GEMINI_4_HYDROGEN_RPM, rpd: config.QUOTA_GEMINI_4_HYDROGEN_RPD, tpm: config.QUOTA_GEMINI_4_HYDROGEN_TPM },
    "gemini-3.5-flash-lite": { rpm: config.QUOTA_GEMINI_3_5_FLASH_LITE_RPM, rpd: config.QUOTA_GEMINI_3_5_FLASH_LITE_RPD, tpm: config.QUOTA_GEMINI_3_5_FLASH_LITE_TPM },
    "gemini-3.1-flash-lite": { rpm: config.QUOTA_GEMINI_3_1_FLASH_LITE_RPM, rpd: config.QUOTA_GEMINI_3_1_FLASH_LITE_RPD, tpm: config.QUOTA_GEMINI_3_1_FLASH_LITE_TPM },
  };
  const t = args.indexOf("--thinking");
  const thinkingLevel = t >= 0 ? args[t + 1] : undefined;
  const cases: Case[] = models.flatMap((model) => [
    { model, label: thinkingLevel ? `normal-thinking-${thinkingLevel}` : "normal", maxOutputTokens: 2000, thinkingLevel },
    ...(args.includes("--no-small") ? [] : [{ model, label: "tiny-output", maxOutputTokens: 24 }]),
  ]);

  const handle = createDb(config.DATABASE_URL, { max: 1 });
  const report: unknown[] = [];
  try {
    for (const c of cases) {
      const l = limits[c.model]!;
      const keys: CounterKey[] = [
        { provider: "gemini", model: c.model, scope: "model", window: "minute", windowStart: minuteStart(), limitRequests: l.rpm, limitTokens: l.tpm },
        { provider: "gemini", model: c.model, scope: "model", window: "day", windowStart: pacificDayStart(), limitRequests: l.rpd, limitTokens: null },
      ];
      const reservation = await reserveQuota(handle.db, { keys, requests: 1, tokens: 300 + c.maxOutputTokens, requestId: "llm-probe" });
      if (!reservation) {
        report.push({ ...c, skipped: "local quota full" });
        continue;
      }
      const body = {
        model: c.model,
        system_instruction: "You are a terse test endpoint. Answer in one short sentence.",
        input: [{ type: "user_input", content: [{ type: "text", text: "Count from one to five in words, then say which model family you are." }] }],
        stream: true,
        store: false,
        generation_config: { max_output_tokens: c.maxOutputTokens, ...(c.thinkingLevel ? { thinking_level: c.thinkingLevel } : {}) },
      };
      const started = performance.now();
      let firstText: number | null = null;
      const events: Record<string, number> = {};
      const deltaTypes: Record<string, number> = {};
      const stepTypes: string[] = [];
      let text = "";
      let usage: unknown = null;
      let status: string | null = null;
      let echoedModel: string | null = null;
      let interactionId: string | null = null;
      let errorEvent: unknown = null;
      const res = await fetch(BASE, { method: "POST", headers: { "x-goog-api-key": key, "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
      const httpStatus = res.status;
      let errorBody: unknown = null;
      if (!res.ok || !res.body) {
        const raw = await res.text();
        try {
          const j = JSON.parse(raw) as { error?: { code?: string; status?: string; message?: string } };
          errorBody = { code: j.error?.code ?? null, status: j.error?.status ?? null, keys: Object.keys(j.error ?? j) };
        } catch {
          errorBody = { nonJson: raw.slice(0, 80) };
        }
      } else {
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let cut;
          while ((cut = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            const name = /^event: ?(.*)$/m.exec(block)?.[1]?.trim() ?? "(none)";
            const data = block.split("\n").filter((x) => x.startsWith("data:")).map((x) => x.slice(5).trimStart()).join("\n");
            events[name] = (events[name] ?? 0) + 1;
            if (!data || data === "[DONE]") continue;
            let j: Record<string, unknown>;
            try {
              j = JSON.parse(data) as Record<string, unknown>;
            } catch {
              continue;
            }
            const evType = (j.event_type as string | undefined) ?? name;
            if (name === "(none)") events[`(data.event_type) ${evType}`] = (events[`(data.event_type) ${evType}`] ?? 0) + 1;
            const inter = j.interaction as Record<string, unknown> | undefined;
            if (inter) {
              echoedModel = (inter.model as string) ?? echoedModel;
              interactionId = (inter.id as string) ?? interactionId;
              status = (inter.status as string) ?? status;
              if (inter.usage) usage = inter.usage;
            }
            if (j.step) stepTypes.push((j.step as { type: string }).type);
            const delta = j.delta as { type?: string; text?: string } | undefined;
            if (delta?.type) {
              deltaTypes[delta.type] = (deltaTypes[delta.type] ?? 0) + 1;
              if (delta.type === "text" && delta.text) {
                firstText ??= performance.now() - started;
                text += delta.text;
              }
            }
            if (j.error) errorEvent = { code: (j.error as { code?: string }).code ?? null };
            if (j.usage) usage = j.usage;
            if (j.status) status = j.status as string;
          }
        }
      }
      const totalMs = performance.now() - started;
      const u = (usage ?? {}) as Record<string, number>;
      await commitQuota(handle.db, reservation, (u.total_input_tokens ?? 0) + (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0) || undefined);
      await handle.db.insert(usageEvents).values({ requestId: "llm-probe", operation: "llm_probe", provider: "gemini", requestedModel: c.model, usedModel: echoedModel ?? c.model, inputTokens: u.total_input_tokens ?? null, outputTokens: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0) || null, durationMs: Math.round(totalMs), status: httpStatus === 200 ? status ?? "unknown" : `http_${httpStatus}` });

      // store=false: the interaction must not be retrievable afterwards (GET is not a generation call).
      let getAfter: number | null = null;
      if (interactionId && c.label.startsWith("normal")) {
        const g = await fetch(`${BASE}/${encodeURIComponent(interactionId)}`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(30_000) });
        getAfter = g.status;
        await g.body?.cancel();
      }
      report.push({
        model: c.model,
        case: c.label,
        maxOutputTokens: c.maxOutputTokens,
        httpStatus,
        errorBody,
        errorEvent,
        echoedModel,
        status,
        events,
        stepTypes,
        deltaTypes,
        textChars: text.length,
        textSample: text.slice(0, 120),
        usage,
        msToFirstText: firstText === null ? null : Math.round(firstText),
        totalMs: Math.round(totalMs),
        interactionIdReturned: interactionId !== null,
        getInteractionAfterStoreFalse: getAfter,
      });
    }
    console.log(JSON.stringify(report, null, 2));
    const [c] = await handle.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM usage_events WHERE request_id = 'llm-probe'`);
    console.error(`usage_events rows for llm-probe: ${c?.n}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
