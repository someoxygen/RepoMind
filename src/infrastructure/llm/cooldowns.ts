import { sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";

/**
 * Model cooldowns in `model_cooldowns` (plan §4.1). Kept in the database, not
 * in memory: on Vercel every request may run in a different instance.
 *
 *  - coded 429 (rate_limit_exceeded / too_many_requests): 60 s;
 *  - quota_exceeded: until the provider's next daily reset (Pacific midnight);
 *  - 503 / timeout: 30 s;
 *  - 429 without a known code: 60 s, then exactly one probe request (DB lock);
 *    a failed probe waits another 60 s; after 3 consecutive uncoded failures
 *    the model is off for 1 hour and the cycle starts again. Any success
 *    clears the row.
 */
export const COOLDOWN = { rateLimitedMs: 60_000, unavailableMs: 30_000, uncodedMs: 60_000, uncodedLongMs: 3_600_000, uncodedMaxFailures: 3, probeStaleMs: 180_000 } as const;

export type CooldownReason = "rate_limited" | "quota_exceeded" | "unavailable" | "uncoded_429" | "uncoded_429_long";

export type ModelAvailability =
  | { ok: true; probe: boolean }
  | { ok: false; until: Date; reason: CooldownReason | "probe_in_flight" };

export async function checkModel(db: Database, provider: string, model: string, now = new Date()): Promise<ModelAvailability> {
  const [row] = await db.execute<{ until: string; reason: CooldownReason; probe_in_flight: boolean; updated_at: string }>(sql`
    SELECT until, reason, probe_in_flight, updated_at FROM model_cooldowns WHERE provider = ${provider} AND model = ${model}`);
  if (!row) return { ok: true, probe: false };
  const until = new Date(row.until);
  if (until > now) return { ok: false, until, reason: row.reason };
  if (!row.reason.startsWith("uncoded")) return { ok: true, probe: false };
  // Uncoded 429 cooldown is over: only one request may go, as a probe.
  const staleBefore = new Date(now.getTime() - COOLDOWN.probeStaleMs).toISOString();
  const won = await db.execute(sql`
    UPDATE model_cooldowns SET probe_in_flight = true, updated_at = ${now.toISOString()}::timestamptz
     WHERE provider = ${provider} AND model = ${model}
       AND (probe_in_flight = false OR updated_at < ${staleBefore}::timestamptz)
    RETURNING 1`);
  return won.length ? { ok: true, probe: true } : { ok: false, until: new Date(now.getTime() + 5_000), reason: "probe_in_flight" };
}

async function upsert(db: Database, provider: string, model: string, until: Date, reason: CooldownReason, failures: number, now: Date) {
  await db.execute(sql`
    INSERT INTO model_cooldowns (provider, model, until, reason, uncoded_failures, probe_in_flight, updated_at)
    VALUES (${provider}, ${model}, ${until.toISOString()}::timestamptz, ${reason}, ${failures}, false, ${now.toISOString()}::timestamptz)
    ON CONFLICT (provider, model) DO UPDATE
      SET until = excluded.until, reason = excluded.reason, uncoded_failures = excluded.uncoded_failures,
          probe_in_flight = false, updated_at = excluded.updated_at`);
}

export async function recordSuccess(db: Database, provider: string, model: string): Promise<void> {
  await db.execute(sql`DELETE FROM model_cooldowns WHERE provider = ${provider} AND model = ${model}`);
}

export async function recordRateLimited(db: Database, provider: string, model: string, now = new Date()) {
  await upsert(db, provider, model, new Date(now.getTime() + COOLDOWN.rateLimitedMs), "rate_limited", 0, now);
}

export async function recordUnavailable(db: Database, provider: string, model: string, now = new Date()) {
  await upsert(db, provider, model, new Date(now.getTime() + COOLDOWN.unavailableMs), "unavailable", 0, now);
}

export async function recordQuotaExceeded(db: Database, provider: string, model: string, resetAt: Date, now = new Date()) {
  await upsert(db, provider, model, resetAt, "quota_exceeded", 0, now);
}

/** Returns the cooldown that was set. */
export async function recordUncoded429(db: Database, provider: string, model: string, now = new Date()): Promise<{ until: Date; failures: number }> {
  const [row] = await db.execute<{ uncoded_failures: number; reason: string }>(sql`
    SELECT uncoded_failures, reason FROM model_cooldowns WHERE provider = ${provider} AND model = ${model}`);
  const failures = (row?.reason === "uncoded_429" ? row.uncoded_failures : 0) + 1;
  if (failures >= COOLDOWN.uncodedMaxFailures) {
    const until = new Date(now.getTime() + COOLDOWN.uncodedLongMs);
    // The long wait restarts the cycle: the next probe failure counts as the first again.
    await upsert(db, provider, model, until, "uncoded_429_long", 0, now);
    return { until, failures };
  }
  const until = new Date(now.getTime() + COOLDOWN.uncodedMs);
  await upsert(db, provider, model, until, "uncoded_429", failures, now);
  return { until, failures };
}

/** A probe that ended without a provider verdict (e.g. cancelled) frees the slot. */
export async function releaseProbe(db: Database, provider: string, model: string): Promise<void> {
  await db.execute(sql`UPDATE model_cooldowns SET probe_in_flight = false WHERE provider = ${provider} AND model = ${model}`);
}
