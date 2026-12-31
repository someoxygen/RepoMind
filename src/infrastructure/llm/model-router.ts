import type { Database } from "@/infrastructure/db";
import { usageEvents } from "@/infrastructure/db";
import { inputWeight } from "@/infrastructure/embeddings";
import { checkModel, recordQuotaExceeded, recordRateLimited, recordSuccess, recordUncoded429, recordUnavailable, releaseProbe } from "./cooldowns";
import { LlmError, type LlmMessage, type LlmProvider, type LlmTask, type LlmUsage, type ThinkingLevel } from "./types";

/**
 * Every LLM call goes through here (plan §4). Modules name a task, never a
 * model. For each model of the task's chain, in order:
 *   cooldown active -> skip; local quota full -> skip (no waiting);
 *   call; before the first text chunk: 429/503/timeout -> cooldown, next model;
 *   400/401/403/safety -> stop, no fallback.
 * After the first text chunk the model is locked: a failure ends the answer
 * as STREAM_INTERRUPTED (nothing is merged from another model).
 * Every request that reached the provider counts as used.
 */

/** Same shape as modules/usage CounterKey; injected so infrastructure does not import modules. */
export interface QuotaKey {
  provider: string;
  model: string;
  scope: string;
  window: "minute" | "day";
  windowStart: Date;
  limitRequests: number | null;
  limitTokens: number | null;
}

export interface QuotaPort {
  /** Atomic; null when any counter is full. */
  reserve(input: { keys: QuotaKey[]; requests: number; tokens: number; requestId: string }): Promise<string | null>;
  commit(reservationId: string, actualTokens?: number): Promise<void>;
  release(reservationId: string): Promise<void>;
  /** For a refused reservation: is any day-window counter full? (day = saved answers, minute = retry soon) */
  dayFull(keys: QuotaKey[], tokens: number): Promise<boolean>;
  minuteStart(now: Date): Date;
  /** Provider day (Gemini: Pacific midnight). */
  dayStart(now: Date): Date;
  nextDayStart(now: Date): Date;
  /** Day of per-IP limits (plan §5.1: UTC), independent of the provider's day. */
}

export interface ModelLimits {
  rpm: number;
  rpd: number;
  tpm: number;
}

export interface RouterConfig {
  provider: LlmProvider;
  db: Database;
  quota: QuotaPort;
  chains: Record<LlmTask, string[]>;
  /** Every model a chain may contain (free profile allowlist, plan §3.1). */
  allowedModels: readonly string[];
  limits: Record<string, ModelLimits>;
  /** Daily requests reserved for a task on a model, e.g. { answer: { "gemini-4-hydrogen": 12 } }. */
  taskShares: Partial<Record<LlmTask, Record<string, number>>>;
  /** Time allowed until the first text chunk, per model; then fall back (plan: timeout). */
  firstTextTimeoutMs: Record<string, number>;
  /** Hard cap on the whole stream after the first chunk. */
  streamTimeoutMs: number;
  /**
   * Per-task overrides (Stage 4): repo analysis runs in the worker, may wait
   * ~2 min for Hydrogen's first text and writes a long JSON answer.
   */
  taskOverrides?: Partial<Record<LlmTask, { firstTextTimeoutMs?: Record<string, number>; streamTimeoutMs?: number; maxOutputTokens?: Record<string, number> }>>;
  thinking: Partial<Record<LlmTask, Record<string, ThinkingLevel>>>;
  defaultMaxOutputTokens: number;
  /** Overrides per model (Gemini counts thinking tokens against this limit). */
  maxOutputTokensByModel?: Record<string, number>;
  /** Write usage_events rows (default: every provider except the fake one). */
  recordUsage?: boolean;
  now?: () => Date;
}

export interface RouteRequest {
  system: string;
  messages: LlmMessage[];
  maxOutputTokens?: number;
  responseSchema?: Record<string, unknown>;
}

export interface RouteContext {
  requestId: string;
  /** Eval mode (plan §4.2): one model, no fallback. */
  pinnedModel?: string;
  signal?: AbortSignal;
  snapshotId?: string;
  /**
   * Whole-request deadline (the ask route has maxDuration 60 s). Every model's
   * first-text and stream timers end by it; a model with less than
   * MIN_ATTEMPT_MS left is not tried. Cut by the deadline -> DEADLINE (no cooldown).
   */
  deadlineAt?: Date;
}

/** Not worth starting a model call with less time than this before the deadline. */
export const MIN_ATTEMPT_MS = 3_000;

export type FallbackReason = "cooldown" | "quota_local" | "rate_limited" | "quota_exhausted" | "unavailable" | "timeout";

export type RouterEvent =
  | { type: "model"; model: string; attempt: number; skipped: { model: string; reason: FallbackReason }[] }
  | { type: "text"; text: string }
  | { type: "done"; model: string; attempt: number; usage: LlmUsage; status: "completed" | "incomplete"; msToFirstText: number | null; ms: number };

/**
 * RATE_LIMITED: a minute limit (429, local RPM/TPM, a 429 cooldown) stopped at least one model.
 * UNAVAILABLE: every model failed with 503/500 or a first-text timeout (or sits in the cooldown one
 * left), with no rate or day limit involved; retrying soon may work, but it is not a rate limit.
 */
export type RouterErrorCode = "RATE_LIMITED" | "UNAVAILABLE" | "QUOTA_EXHAUSTED" | "STREAM_INTERRUPTED" | "SAFETY_BLOCKED" | "LLM_FAILED" | "ABORTED" | "DEADLINE";

export class RouterError extends Error {
  constructor(
    readonly code: RouterErrorCode,
    readonly details: { retryAfterSec?: number; model?: string; skipped?: { model: string; reason: FallbackReason }[] } = {},
  ) {
    super(code);
    this.name = "RouterError";
  }
}

export class ModelRouter {
  private readonly now: () => Date;
  constructor(private readonly config: RouterConfig) {
    this.now = config.now ?? (() => new Date());
    for (const [task, chain] of Object.entries(config.chains)) {
      for (const m of chain) if (!config.allowedModels.includes(m)) throw new Error(`model "${m}" in the ${task} chain is not allowed by this profile`);
    }
  }

  get providerId(): string {
    return this.config.provider.id;
  }

  chain(task: LlmTask): readonly string[] {
    return this.config.chains[task];
  }

  /** Estimated input tokens: weight / 4 x 1.3 (non-ASCII counted 3x, plan §5.2 rule 7). */
  static estimateInput(req: Pick<RouteRequest, "system" | "messages">): number {
    const w = inputWeight(req.system) + req.messages.reduce((n, m) => n + inputWeight(m.content) + 4, 0);
    return Math.ceil((w / 4) * 1.3);
  }

  private keys(task: LlmTask, model: string, now: Date): QuotaKey[] {
    const p = this.config.provider.id;
    const l = this.config.limits[model];
    const day = this.config.quota.dayStart(now);
    const keys: QuotaKey[] = [
      { provider: p, model, scope: "model", window: "minute", windowStart: this.config.quota.minuteStart(now), limitRequests: l?.rpm ?? null, limitTokens: l?.tpm ?? null },
      { provider: p, model, scope: "model", window: "day", windowStart: day, limitRequests: l?.rpd ?? null, limitTokens: null },
    ];
    const share = this.config.taskShares[task]?.[model];
    if (share !== undefined) keys.push({ provider: p, model, scope: `task:${task}`, window: "day", windowStart: day, limitRequests: share, limitTokens: null });
    return keys;
  }

  async *route(task: LlmTask, req: RouteRequest, ctx: RouteContext): AsyncGenerator<RouterEvent> {
    const { db, provider, quota } = this.config;
    const chain = ctx.pinnedModel ? [ctx.pinnedModel] : this.config.chains[task];
    if (ctx.pinnedModel && !this.config.allowedModels.includes(ctx.pinnedModel)) throw new Error(`pinned model "${ctx.pinnedModel}" is not allowed`);
    const inputEstimate = ModelRouter.estimateInput(req);
    const skipped: { model: string; reason: FallbackReason }[] = [];
    let dayLimited = false;
    // Whether a rate limit (not only 503s/timeouts) was involved; decides RATE_LIMITED vs UNAVAILABLE.
    let rateLimited = false;
    let retryAt: Date | null = null;
    const noteRetry = (d: Date) => (retryAt = !retryAt || d < retryAt ? d : retryAt);
    let attempt = 0;

    for (const model of chain) {
      if (ctx.signal?.aborted) throw new RouterError("ABORTED");
      const now = this.now();
      const left = ctx.deadlineAt ? ctx.deadlineAt.getTime() - now.getTime() : Infinity;
      if (left < MIN_ATTEMPT_MS) throw new RouterError("DEADLINE", { skipped });
      const over = this.config.taskOverrides?.[task];
      const maxOutputTokens = req.maxOutputTokens ?? over?.maxOutputTokens?.[model] ?? this.config.maxOutputTokensByModel?.[model] ?? this.config.defaultMaxOutputTokens;
      const estimate = inputEstimate + maxOutputTokens;
      const avail = await checkModel(db, provider.id, model, now);
      if (!avail.ok) {
        skipped.push({ model, reason: "cooldown" });
        if (avail.reason === "quota_exceeded") dayLimited = true;
        else noteRetry(avail.until);
        if (avail.reason !== "unavailable") rateLimited = true;
        continue;
      }
      const keys = this.keys(task, model, now);
      const reservation = await quota.reserve({ keys, requests: 1, tokens: estimate, requestId: ctx.requestId });
      if (!reservation) {
        if (avail.probe) await releaseProbe(db, provider.id, model);
        skipped.push({ model, reason: "quota_local" });
        if (await quota.dayFull(keys, estimate)) dayLimited = true;
        else noteRetry(new Date(quota.minuteStart(now).getTime() + 60_000));
        rateLimited = true;
        continue;
      }

      attempt++;
      yield { type: "model", model, attempt, skipped: [...skipped] };
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      let timedOut = false;
      let cutByDeadline = false;
      const modelFirst = over?.firstTextTimeoutMs?.[model] ?? this.config.firstTextTimeoutMs[model] ?? 60_000;
      const streamCap = over?.streamTimeoutMs ?? this.config.streamTimeoutMs;
      const firstTimer = setTimeout(() => {
        timedOut = true;
        cutByDeadline = left < modelFirst;
        controller.abort();
      }, Math.min(modelFirst, left));
      let streamTimer: ReturnType<typeof setTimeout> | undefined;
      const started = performance.now();
      let firstAt: number | null = null;
      let sentText = false;
      try {
        for await (const ev of provider.stream({ model, system: req.system, messages: req.messages, maxOutputTokens, thinkingLevel: this.config.thinking[task]?.[model], responseSchema: req.responseSchema, signal: controller.signal })) {
          if (ev.type === "text") {
            if (!sentText) {
              sentText = true;
              firstAt = performance.now() - started;
              clearTimeout(firstTimer);
              const leftNow = ctx.deadlineAt ? ctx.deadlineAt.getTime() - Date.now() : Infinity;
              streamTimer = setTimeout(() => {
                timedOut = true;
                controller.abort();
              }, Math.max(0, Math.min(streamCap, leftNow)));
            }
            yield { type: "text", text: ev.text };
          } else {
            const actual = ev.usage.inputTokens + ev.usage.outputTokens + ev.usage.thoughtTokens;
            await quota.commit(reservation, actual || undefined);
            await recordSuccess(db, provider.id, model);
            const ms = performance.now() - started;
            await this.usage(task, chain[0]!, model, skipped.at(-1)?.reason ?? null, attempt, ev.usage, ms, ev.status, ctx);
            yield { type: "done", model: ev.model || model, attempt, usage: ev.usage, status: ev.status, msToFirstText: firstAt === null ? null : Math.round(firstAt), ms: Math.round(ms) };
            return;
          }
        }
        throw new LlmError("unavailable", null, "no_done_event");
      } catch (raw) {
        const ms = performance.now() - started;
        // Every request that reached the provider is used (rule 2-4); without a count, the estimate.
        await quota.commit(reservation);
        const error = raw instanceof LlmError ? raw : new LlmError(controller.signal.aborted ? "aborted" : "other", null, null);
        const kind = timedOut && !ctx.signal?.aborted ? "timeout" : error.kind;
        await this.usage(task, chain[0]!, model, skipped.at(-1)?.reason ?? null, attempt, null, ms, `error:${kind}`, ctx);
        if (ctx.signal?.aborted || kind === "aborted") {
          if (avail.probe) await releaseProbe(db, provider.id, model);
          throw new RouterError("ABORTED", { model });
        }
        if (sentText) throw new RouterError("STREAM_INTERRUPTED", { model });
        if (cutByDeadline && kind === "timeout") {
          // Our deadline, not necessarily the model's fault: no cooldown.
          if (avail.probe) await releaseProbe(db, provider.id, model);
          throw new RouterError("DEADLINE", { model, skipped: [...skipped, { model, reason: "timeout" }] });
        }
        const t = this.now();
        switch (kind) {
          case "rate_limited":
          case "too_many_requests":
            await recordRateLimited(db, provider.id, model, t);
            rateLimited = true;
            skipped.push({ model, reason: "rate_limited" });
            noteRetry(new Date(t.getTime() + 60_000));
            continue;
          case "rate_limited_uncoded": {
            const c = await recordUncoded429(db, provider.id, model, t);
            rateLimited = true;
            skipped.push({ model, reason: "rate_limited" });
            noteRetry(c.until);
            continue;
          }
          case "quota_exceeded":
            await recordQuotaExceeded(db, provider.id, model, quota.nextDayStart(t), t);
            skipped.push({ model, reason: "quota_exhausted" });
            dayLimited = true;
            continue;
          case "unavailable":
          case "timeout":
            await recordUnavailable(db, provider.id, model, t);
            skipped.push({ model, reason: kind });
            noteRetry(new Date(t.getTime() + 30_000));
            continue;
          case "safety":
            throw new RouterError("SAFETY_BLOCKED", { model });
          default:
            // 400 / 401 / 403 / unknown: our request or key is wrong; another model would fail the same way.
            if (avail.probe) await releaseProbe(db, provider.id, model);
            throw new RouterError("LLM_FAILED", { model });
        }
      } finally {
        clearTimeout(firstTimer);
        if (streamTimer) clearTimeout(streamTimer);
        ctx.signal?.removeEventListener("abort", onAbort);
      }
    }
    const wait = retryAt ? Math.max(1, Math.ceil(((retryAt as Date).getTime() - this.now().getTime()) / 1000)) : undefined;
    // Plan §4.1: all minute-limited -> RATE_LIMITED (retry soon); any model out for the day -> saved answers.
    if (dayLimited) throw new RouterError("QUOTA_EXHAUSTED", { retryAfterSec: wait, skipped });
    // Only 503s/timeouts: not a rate limit. (Stage 5: the Hydrogen judge's 503s were logged as RATE_LIMITED.)
    if (!rateLimited) throw new RouterError("UNAVAILABLE", { retryAfterSec: wait ?? 30, skipped });
    throw new RouterError("RATE_LIMITED", { retryAfterSec: wait ?? 60, skipped });
  }

  private async usage(task: LlmTask, requested: string, used: string, fallback: FallbackReason | null, attempt: number, usage: LlmUsage | null, ms: number, status: string, ctx: RouteContext) {
    if (!(this.config.recordUsage ?? this.config.provider.id !== "fake")) return;
    await this.config.db.insert(usageEvents).values({
      requestId: ctx.requestId,
      operation: `llm_${task}`,
      provider: this.config.provider.id,
      requestedModel: requested,
      usedModel: used,
      fallbackReason: fallback,
      attempt,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage ? usage.outputTokens + usage.thoughtTokens : null,
      durationMs: Math.round(ms),
      status,
      snapshotId: ctx.snapshotId ?? null,
    });
  }
}
