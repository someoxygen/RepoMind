import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { usageEvents } from "@/infrastructure/db";
import { FREE_LLM_MODELS, ProfileError, parseEnv, validateModels } from "@/infrastructure/config";
import { COOLDOWN, FakeLlmProvider, LlmError, ModelRouter, type RouterConfig, RouterError, type RouterEvent } from "@/infrastructure/llm";
import { llmQuotaPort, nextPacificMidnight, pacificDayStart } from "@/modules/usage";
import { openTestDb, resetDb } from "./helpers";

const handle = openTestDb();
const { db } = handle;
beforeEach(() => resetDb(handle));
afterAll(() => handle.close());

const H = "gemini-4-hydrogen";
const F5 = "gemini-3.5-flash-lite";
const F1 = "gemini-3.1-flash-lite";

function router(provider: FakeLlmProvider, over: Partial<RouterConfig> & { clock?: { t: Date } } = {}) {
  const clock = over.clock ?? { t: new Date() };
  return new ModelRouter({
    provider,
    db,
    quota: llmQuotaPort(db),
    chains: { answer: [H, F5, F1], analyze: [H, F5], expand: [F1], judge: [F5] },
    allowedModels: FREE_LLM_MODELS,
    limits: { [H]: { rpm: 4, rpd: 16, tpm: 200_000 }, [F5]: { rpm: 12, rpd: 400, tpm: 200_000 }, [F1]: { rpm: 8, rpd: 400, tpm: 200_000 } },
    taskShares: { analyze: { [H]: 16 } },
    firstTextTimeoutMs: { [H]: 2_000, [F5]: 2_000, [F1]: 2_000 },
    streamTimeoutMs: 5_000,
    thinking: { answer: { [H]: "low" } },
    defaultMaxOutputTokens: 200,
    recordUsage: true,
    now: () => clock.t,
    ...over,
  });
}

const req = { system: "sys", messages: [{ role: "user" as const, content: "question" }] };
const ctx = (extra: object = {}) => ({ requestId: `t-${Math.random().toString(36).slice(2)}`, ...extra });

async function collect(gen: AsyncGenerator<RouterEvent>) {
  const events: RouterEvent[] = [];
  let error: unknown = null;
  try {
    for await (const e of gen) events.push(e);
  } catch (err) {
    error = err;
  }
  const text = events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
  const done = events.find((e) => e.type === "done") as Extract<RouterEvent, { type: "done" }> | undefined;
  const models = events.filter((e) => e.type === "model").map((e) => (e as { model: string }).model);
  return { events, error, text, done, models };
}

const cooldown = async (model: string) =>
  (await db.execute<{ until: string; reason: string; uncoded_failures: number; probe_in_flight: boolean }>(sql`SELECT until, reason, uncoded_failures, probe_in_flight FROM model_cooldowns WHERE model = ${model}`))[0];

describe("ModelRouter fallback (plan §4.1)", () => {
  it("daily quota_exceeded: cooldown until the next Pacific midnight, next model answers", async () => {
    const p = new FakeLlmProvider().script(H, [{ kind: "fail", error: new LlmError("quota_exceeded", 429, "quota_exceeded") }]).script("*", [{ kind: "reply", text: "ok from flash" }]);
    const clock = { t: new Date("2026-12-27T20:00:00Z") };
    const r = await collect(router(p, { clock }).route("answer", req, ctx()));
    expect(r.error).toBeNull();
    expect(r.models).toEqual([H, F5]);
    expect(r.done!.model).toBe(F5);
    const c = await cooldown(H);
    expect(c!.reason).toBe("quota_exceeded");
    expect(new Date(c!.until).toISOString()).toBe(nextPacificMidnight(clock.t).toISOString());
    expect(new Date(c!.until).toISOString()).toBe("2026-12-28T08:00:00.000Z"); // PST = UTC-8
  });

  it("per-minute rate_limit_exceeded: short cooldown (not until midnight), next model", async () => {
    const p = new FakeLlmProvider().script(H, [{ kind: "fail", error: new LlmError("rate_limited", 429, "rate_limit_exceeded") }]).script("*", [{ kind: "reply", text: "ok" }]);
    const clock = { t: new Date("2026-12-27T20:00:00Z") };
    const r = await collect(router(p, { clock }).route("answer", req, ctx()));
    expect(r.done!.model).toBe(F5);
    const c = await cooldown(H);
    expect(c!.reason).toBe("rate_limited");
    expect(new Date(c!.until).getTime() - clock.t.getTime()).toBe(COOLDOWN.rateLimitedMs);
    // While cooling down the model is skipped without a call.
    const calls = p.calls.length;
    const again = await collect(router(p, { clock }).route("answer", req, ctx()));
    expect(again.models).toEqual([F5]);
    expect(p.calls.length).toBe(calls + 1);
  });

  it("503 and a first-text timeout both fall back to the next model", async () => {
    const p = new FakeLlmProvider()
      .script(H, [{ kind: "fail", error: new LlmError("unavailable", 503, "service_unavailable") }])
      .script(F5, [{ kind: "reply", text: "late", delayMs: 3_000 }])
      .script(F1, [{ kind: "reply", text: "from 3.1" }]);
    const r = await collect(router(p).route("answer", req, ctx()));
    expect(r.models).toEqual([H, F5, F1]);
    expect(r.text).toBe("from 3.1");
    expect((await cooldown(H))!.reason).toBe("unavailable");
    expect((await cooldown(F5))!.reason).toBe("unavailable");
    const events = await db.select().from(usageEvents);
    expect(events.map((e) => e.status)).toEqual(["error:unavailable", "error:timeout", "completed"]);
    expect(events[2]).toMatchObject({ requestedModel: H, usedModel: F1, fallbackReason: "timeout", attempt: 3 });
  });

  it("a failure after the first text chunk ends the answer as STREAM_INTERRUPTED and never merges another model", async () => {
    const p = new FakeLlmProvider().script(H, [{ kind: "failAfter", text: "half an ", error: new LlmError("unavailable", 503, "service_unavailable") }]);
    const r = await collect(router(p).route("answer", req, ctx()));
    expect(r.text).toBe("half an ");
    expect(r.error).toBeInstanceOf(RouterError);
    expect((r.error as RouterError).code).toBe("STREAM_INTERRUPTED");
    expect(p.calls.map((c) => c.model)).toEqual([H]);
  });

  it.each([
    ["400 invalid request", new LlmError("invalid_request", 400, "invalid_request"), "LLM_FAILED"],
    ["401 bad key", new LlmError("auth", 401, "authentication"), "LLM_FAILED"],
    ["403 permission", new LlmError("auth", 403, "permission_denied"), "LLM_FAILED"],
    ["safety block", new LlmError("safety", null, "safety"), "SAFETY_BLOCKED"],
  ])("%s: stops without falling back", async (_name, error, code) => {
    const p = new FakeLlmProvider().script(H, [{ kind: "fail", error }]);
    const r = await collect(router(p).route("answer", req, ctx()));
    expect((r.error as RouterError).code).toBe(code);
    expect(p.calls.map((c) => c.model)).toEqual([H]);
  });

  it("all models minute-limited -> RATE_LIMITED with a retry time; one out for the day -> QUOTA_EXHAUSTED (saved answers)", async () => {
    const rl = new LlmError("rate_limited", 429, "rate_limit_exceeded");
    const p = new FakeLlmProvider().script("*", [{ kind: "fail", error: rl }]);
    const r = await collect(router(p).route("answer", req, ctx()));
    expect((r.error as RouterError).code).toBe("RATE_LIMITED");
    expect((r.error as RouterError).details.retryAfterSec).toBeGreaterThan(0);
    expect((r.error as RouterError).details.skipped!.map((s) => s.reason)).toEqual(["rate_limited", "rate_limited", "rate_limited"]);

    await resetDb(handle);
    const q = new LlmError("quota_exceeded", 429, "quota_exceeded");
    const p2 = new FakeLlmProvider().script(H, [{ kind: "fail", error: q }]).script(F5, [{ kind: "fail", error: q }]).script(F1, [{ kind: "fail", error: rl }]);
    const r2 = await collect(router(p2).route("answer", req, ctx()));
    expect((r2.error as RouterError).code).toBe("QUOTA_EXHAUSTED");
  });

  it("free profile refuses a paid or non-allowlisted model at startup", () => {
    const base = { APP_PROFILE: "free", DATABASE_URL: "postgres://x/y", GEMINI_API_KEY: "k", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" };
    expect(() => validateModels(parseEnv({ ...base, LLM_CHAIN_ANSWER: "gemini-4-hydrogen,claude-opus-5-6" }))).toThrow(ProfileError);
    expect(() => validateModels(parseEnv({ ...base, LLM_CHAIN_ANSWER: "gemini-3.8-flash" }))).toThrow(ProfileError);
    expect(() => router(new FakeLlmProvider(), { chains: { answer: ["claude-opus-5-6"], analyze: [H], expand: [F1], judge: [F5] } })).toThrow(/not allowed/);
  });

  it("only 503s/timeouts (also their cooldowns) -> UNAVAILABLE, not RATE_LIMITED; a rate limit anywhere -> RATE_LIMITED", async () => {
    // Stage 5: the pinned Hydrogen judge got 503s and the eval logged them as RATE_LIMITED.
    const u = new LlmError("unavailable", 503, "service_unavailable");
    const pinned = await collect(router(new FakeLlmProvider().script(H, [{ kind: "fail", error: u }])).route("judge", req, ctx({ pinnedModel: H })));
    expect((pinned.error as RouterError).code).toBe("UNAVAILABLE");
    expect((pinned.error as RouterError).details.skipped!.map((s) => s.reason)).toEqual(["unavailable"]);
    // The next call finds Hydrogen in the 503 cooldown: still UNAVAILABLE, no request sent.
    const p2 = new FakeLlmProvider();
    const again = await collect(router(p2).route("judge", req, ctx({ pinnedModel: H })));
    expect((again.error as RouterError).code).toBe("UNAVAILABLE");
    expect(p2.calls).toHaveLength(0);

    await resetDb(handle);
    const all = await collect(router(new FakeLlmProvider().script("*", [{ kind: "fail", error: u }])).route("answer", req, ctx()));
    expect((all.error as RouterError).code).toBe("UNAVAILABLE");

    await resetDb(handle);
    const rl = new LlmError("rate_limited", 429, "rate_limit_exceeded");
    const mixed = await collect(router(new FakeLlmProvider().script(H, [{ kind: "fail", error: u }]).script("*", [{ kind: "fail", error: rl }])).route("answer", req, ctx()));
    expect((mixed.error as RouterError).code).toBe("RATE_LIMITED");
  });

  it("pinned model (eval mode): one model, no fallback", async () => {
    const p = new FakeLlmProvider().script(F5, [{ kind: "fail", error: new LlmError("rate_limited", 429, "rate_limit_exceeded") }]);
    const r = await collect(router(p).route("answer", req, ctx({ pinnedModel: F5 })));
    expect((r.error as RouterError).code).toBe("RATE_LIMITED");
    expect(p.calls.map((c) => c.model)).toEqual([F5]);
  });

  it("cancelling stops the request and counts it as used at the estimate", async () => {
    const p = new FakeLlmProvider().script(H, [{ kind: "reply", text: "a b c d e f g h", chunkDelayMs: 200 }]);
    const controller = new AbortController();
    const gen = router(p).route("answer", req, ctx({ signal: controller.signal }));
    const seen: string[] = [];
    let error: unknown = null;
    try {
      for await (const e of gen) {
        if (e.type === "text") {
          seen.push(e.text);
          controller.abort();
        }
      }
    } catch (err) {
      error = err;
    }
    expect((error as RouterError).code).toBe("ABORTED");
    expect(seen.length).toBe(1);
    const [counter] = await db.execute<{ used_requests: number; used_tokens: number; reserved_requests: number }>(sql`SELECT used_requests, used_tokens, reserved_requests FROM quota_counters WHERE model = ${H} AND scope = 'model' AND "window" = 'day'`);
    expect(counter).toMatchObject({ used_requests: 1, reserved_requests: 0 });
    expect(counter!.used_tokens).toBe(ModelRouter.estimateInput(req) + 200);
  });
});

describe("ModelRouter quotas (plan §5)", () => {
  it("skips a model whose local quota is full without calling it (fallback reason quota_local)", async () => {
    const p = new FakeLlmProvider().script("*", [{ kind: "reply", text: "ok" }]);
    const r0 = router(p, { limits: { [H]: { rpm: 1, rpd: 16, tpm: 200_000 }, [F5]: { rpm: 12, rpd: 400, tpm: 200_000 }, [F1]: { rpm: 8, rpd: 400, tpm: 200_000 } } });
    expect((await collect(r0.route("answer", req, ctx()))).done!.model).toBe(H);
    const second = await collect(r0.route("answer", req, ctx()));
    expect(second.done!.model).toBe(F5);
    expect(p.calls.map((c) => c.model)).toEqual([H, F5]);
    const [ev] = await db.select().from(usageEvents).where(sql`used_model = ${F5}`);
    expect(ev).toMatchObject({ fallbackReason: "quota_local", attempt: 1 });
  });

  it("two concurrent requests for the last slot: exactly one gets the model", async () => {
    const p = new FakeLlmProvider().script("*", [{ kind: "reply", text: "ok", delayMs: 50 }]);
    const r0 = router(p, { limits: { [H]: { rpm: 4, rpd: 1, tpm: 200_000 }, [F5]: { rpm: 12, rpd: 400, tpm: 200_000 }, [F1]: { rpm: 8, rpd: 400, tpm: 200_000 } } });
    const [a, b] = await Promise.all([collect(r0.route("answer", req, ctx())), collect(r0.route("answer", req, ctx()))]);
    expect([a.done!.model, b.done!.model].sort()).toEqual([H, F5].sort());
  });

  it("task share: Hydrogen's 16 daily requests are reserved for analyze; no per-IP model limit", async () => {
    const p = new FakeLlmProvider().script("*", [{ kind: "reply", text: "ok" }]);
    const limits = { [H]: { rpm: 100, rpd: 16, tpm: 10_000_000 }, [F5]: { rpm: 100, rpd: 400, tpm: 10_000_000 }, [F1]: { rpm: 100, rpd: 400, tpm: 10_000_000 } };
    const r0 = router(p, { limits, taskShares: { analyze: { [H]: 2 } } });
    const used: string[] = [];
    for (let i = 0; i < 3; i++) used.push((await collect(r0.route("analyze", req, ctx()))).done!.model);
    expect(used).toEqual([H, H, F5]); // the share, not the model's 16
    // The same caller can keep asking: there is no IP key in the reservation any more.
    const keys = await db.execute<{ scope: string }>(sql`SELECT DISTINCT scope FROM quota_counters`);
    expect(keys.map((k) => k.scope).filter((x) => x.startsWith("ip_model"))).toEqual([]);
  });

  it("the live answer chain from the env defaults never contains Hydrogen", () => {
    const env = parseEnv({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x" });
    expect(env.LLM_CHAIN_ANSWER).toEqual([F5, F1]);
    expect(env.QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE).toBe(16);
  });

  it("repo analysis defaults to 3.5 Flash-Lite; Hydrogen is only chosen through the env", () => {
    expect(parseEnv({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x" }).LLM_CHAIN_ANALYZE).toEqual([F5]);
    const opted = parseEnv({ DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x", LLM_CHAIN_ANALYZE: "gemini-4-hydrogen,gemini-3.5-flash-lite" });
    expect(opted.LLM_CHAIN_ANALYZE).toEqual([H, F5]);
    expect(() => router(new FakeLlmProvider(), { chains: { answer: [F5, F1], analyze: opted.LLM_CHAIN_ANALYZE, expand: [F1], judge: [F5] } })).not.toThrow();
  });

  it("deadline: the first-text timer is cut at the request deadline -> DEADLINE, no cooldown, no fallback", async () => {
    const p = new FakeLlmProvider().script(H, [{ kind: "reply", text: "late", delayMs: 5_000 }]);
    const r0 = router(p, { firstTextTimeoutMs: { [H]: 10_000, [F5]: 10_000, [F1]: 10_000 } });
    const t0 = Date.now();
    const r = await collect(r0.route("answer", req, ctx({ deadlineAt: new Date(Date.now() + 3_500) })));
    expect((r.error as RouterError).code).toBe("DEADLINE");
    expect(Date.now() - t0).toBeLessThan(4_500);
    expect(r.models).toEqual([H]);
    expect(await cooldown(H)).toBeUndefined();
  });

  it("deadline: a model is not started with less than 3 s left", async () => {
    const p = new FakeLlmProvider().script("*", [{ kind: "reply", text: "ok" }]);
    const r = await collect(router(p).route("answer", req, ctx({ deadlineAt: new Date(Date.now() + 2_000) })));
    expect((r.error as RouterError).code).toBe("DEADLINE");
    expect(r.models).toEqual([]);
  });

  it("deadline: a model's own timeout before the deadline still falls back with a cooldown", async () => {
    const p = new FakeLlmProvider().script(H, [{ kind: "reply", text: "late", delayMs: 5_000 }]).script(F5, [{ kind: "reply", text: "ok" }]);
    const r = await collect(router(p, { firstTextTimeoutMs: { [H]: 300, [F5]: 2_000, [F1]: 2_000 } }).route("answer", req, ctx({ deadlineAt: new Date(Date.now() + 20_000) })));
    expect(r.done!.model).toBe(F5);
    expect((await cooldown(H))?.reason).toBe("unavailable");
  });

  it("day windows follow Pacific midnight", () => {
    expect(pacificDayStart(new Date("2026-12-27T07:59:00Z")).toISOString()).toBe("2026-12-26T08:00:00.000Z");
    expect(pacificDayStart(new Date("2026-12-27T08:00:00Z")).toISOString()).toBe("2026-12-27T08:00:00.000Z");
    // Summer time (PDT = UTC-7) and the DST switch days.
    expect(pacificDayStart(new Date("2026-07-01T12:00:00Z")).toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(nextPacificMidnight(new Date("2026-03-08T12:00:00Z")).toISOString()).toBe("2026-03-09T07:00:00.000Z");
    expect(nextPacificMidnight(new Date("2026-11-01T12:00:00Z")).toISOString()).toBe("2026-11-02T08:00:00.000Z");
  });
});

describe("uncoded 429 probe rule (plan §4.1)", () => {
  const uncoded = new LlmError("rate_limited_uncoded", 429, null);

  it("60 s cooldown, then exactly one probe; 3 consecutive failures -> 1 hour; success resets; never until midnight", async () => {
    const clock = { t: new Date("2026-12-27T20:00:00Z") };
    const p = new FakeLlmProvider().script(H, [{ kind: "fail", error: uncoded }]).script("*", [{ kind: "reply", text: "ok" }]);
    const r0 = router(p, { clock });
    const hydrogenCalls = () => p.calls.filter((c) => c.model === H).length;

    await collect(r0.route("answer", req, ctx()));
    let c = await cooldown(H);
    expect(c).toMatchObject({ reason: "uncoded_429", uncoded_failures: 1 });
    expect(new Date(c!.until).getTime() - clock.t.getTime()).toBe(60_000);

    // Inside the 60 s: skipped.
    clock.t = new Date(clock.t.getTime() + 30_000);
    await collect(r0.route("answer", req, ctx()));
    expect(hydrogenCalls()).toBe(1);

    // After 60 s: two concurrent requests, only one probes Hydrogen.
    clock.t = new Date(clock.t.getTime() + 31_000);
    await Promise.all([collect(r0.route("answer", req, ctx())), collect(r0.route("answer", req, ctx()))]);
    expect(hydrogenCalls()).toBe(2);
    c = await cooldown(H);
    expect(c).toMatchObject({ reason: "uncoded_429", uncoded_failures: 2 });

    // Third consecutive failure, at least 60 s later: off for one hour, not until midnight.
    clock.t = new Date(clock.t.getTime() + 61_000);
    await collect(r0.route("answer", req, ctx()));
    expect(hydrogenCalls()).toBe(3);
    c = await cooldown(H);
    expect(c!.reason).toBe("uncoded_429_long");
    expect(new Date(c!.until).getTime() - clock.t.getTime()).toBe(3_600_000);

    // After the hour, one probe again; this time it succeeds and the row is cleared.
    p.script(H, [{ kind: "reply", text: "back" }]);
    clock.t = new Date(clock.t.getTime() + 3_600_001);
    const back = await collect(r0.route("answer", req, ctx()));
    expect(back.done!.model).toBe(H);
    expect(await cooldown(H)).toBeUndefined();
  });
});
