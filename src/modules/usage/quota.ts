import { sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";

/**
 * Atomic quota reservations (plan §5.2). A call is allowed only if every
 * counter it touches has room for used + reserved + this request. Rows are
 * locked in a fixed order, so concurrent reservations cannot deadlock or
 * overshoot a limit.
 */

export interface CounterKey {
  provider: string;
  model: string;
  /** 'model' | 'task:<name>' | 'ip:<hash>' | 'ip_model:<hash>:<model>' */
  scope: string;
  window: "minute" | "day";
  windowStart: Date;
  limitRequests: number | null;
  /** Token-like units: tokens for LLMs, neurons for Cloudflare. */
  limitTokens: number | null;
}

export interface ReserveInput {
  keys: CounterKey[];
  requests: number;
  tokens: number;
  requestId: string;
  ttlSeconds?: number;
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
class NoRoom extends Error {}

const keyId = (k: Pick<CounterKey, "provider" | "model" | "scope" | "window" | "windowStart">) =>
  `${k.provider}|${k.model}|${k.scope}|${k.window}|${k.windowStart.toISOString()}`;

interface StoredKey {
  provider: string;
  model: string;
  scope: string;
  window: string;
  windowStart: string;
}

/** Returns a reservation id, or null if any counter is full (the caller must not call the provider). */
export async function reserveQuota(db: Database, input: ReserveInput): Promise<string | null> {
  const keys = [...input.keys].sort((a, b) => (keyId(a) < keyId(b) ? -1 : 1));
  try {
    return await db.transaction(async (tx) => {
      await expireStale(tx);
      for (const k of keys) {
        await tx.execute(sql`
          INSERT INTO quota_counters (provider, model, scope, "window", window_start, limit_requests, limit_tokens)
          VALUES (${k.provider}, ${k.model}, ${k.scope}, ${k.window}, ${k.windowStart.toISOString()}::timestamptz, ${k.limitRequests}, ${k.limitTokens})
          ON CONFLICT (provider, model, scope, "window", window_start)
          DO UPDATE SET limit_requests = excluded.limit_requests, limit_tokens = excluded.limit_tokens`);
      }
      for (const k of keys) {
        const rows = await tx.execute(sql`
          UPDATE quota_counters
             SET reserved_requests = reserved_requests + ${input.requests},
                 reserved_tokens = reserved_tokens + ${input.tokens}
           WHERE provider = ${k.provider} AND model = ${k.model} AND scope = ${k.scope}
             AND "window" = ${k.window} AND window_start = ${k.windowStart.toISOString()}::timestamptz
             AND (limit_requests IS NULL OR used_requests + reserved_requests + ${input.requests} <= limit_requests)
             AND (limit_tokens IS NULL OR used_tokens + reserved_tokens + ${input.tokens} <= limit_tokens)
          RETURNING 1`);
        if (rows.length === 0) throw new NoRoom();
      }
      const stored: StoredKey[] = keys.map((k) => ({ provider: k.provider, model: k.model, scope: k.scope, window: k.window, windowStart: k.windowStart.toISOString() }));
      const [row] = await tx.execute<{ id: string }>(sql`
        INSERT INTO quota_reservations (counter_keys, requests, est_tokens, request_id, expires_at)
        VALUES (${JSON.stringify(stored)}::jsonb, ${input.requests}, ${input.tokens}, ${input.requestId},
                now() + make_interval(secs => ${input.ttlSeconds ?? 300}))
        RETURNING id`);
      return row!.id;
    });
  } catch (error) {
    if (error instanceof NoRoom) return null;
    throw error;
  }
}

/** Moves the reservation to "used" with the real token count (or the estimate if unknown). */
export async function commitQuota(db: Database, reservationId: string, actualTokens?: number): Promise<void> {
  await db.transaction(async (tx) => {
    const [r] = await tx.execute<{ counter_keys: StoredKey[]; requests: number; est_tokens: number }>(sql`
      UPDATE quota_reservations SET status = 'committed', actual_tokens = ${actualTokens ?? null}
       WHERE id = ${reservationId} AND status = 'open'
      RETURNING counter_keys, requests, est_tokens`);
    if (!r) return; // already expired: it was counted at the estimate (rule 4)
    await settle(tx, r.counter_keys, r.requests, r.est_tokens, r.requests, actualTokens ?? r.est_tokens);
  });
}

/** For requests rejected before reaching the provider (rule 5): nothing is counted. */
export async function releaseQuota(db: Database, reservationId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [r] = await tx.execute<{ counter_keys: StoredKey[]; requests: number; est_tokens: number }>(sql`
      UPDATE quota_reservations SET status = 'released' WHERE id = ${reservationId} AND status = 'open'
      RETURNING counter_keys, requests, est_tokens`);
    if (r) await settle(tx, r.counter_keys, r.requests, r.est_tokens, 0, 0);
  });
}

/** Expired open reservations count as used at their estimate (rule 4). */
async function expireStale(tx: Tx): Promise<void> {
  const expired = await tx.execute<{ counter_keys: StoredKey[]; requests: number; est_tokens: number }>(sql`
    UPDATE quota_reservations SET status = 'expired'
     WHERE status = 'open' AND expires_at < now()
    RETURNING counter_keys, requests, est_tokens`);
  for (const r of expired) await settle(tx, r.counter_keys, r.requests, r.est_tokens, r.requests, r.est_tokens);
}

async function settle(tx: Tx, keys: StoredKey[], reservedReq: number, reservedTok: number, usedReq: number, usedTok: number) {
  // Same lock order as reserveQuota.
  const order = (k: StoredKey) => `${k.provider}|${k.model}|${k.scope}|${k.window}|${k.windowStart}`;
  for (const k of [...keys].sort((a, b) => (order(a) < order(b) ? -1 : 1))) {
    await tx.execute(sql`
      UPDATE quota_counters
         SET reserved_requests = greatest(reserved_requests - ${reservedReq}, 0),
             reserved_tokens = greatest(reserved_tokens - ${reservedTok}, 0),
             used_requests = used_requests + ${usedReq},
             used_tokens = used_tokens + ${usedTok}
       WHERE provider = ${k.provider} AND model = ${k.model} AND scope = ${k.scope}
         AND "window" = ${k.window} AND window_start = ${k.windowStart}::timestamptz`);
  }
}

/** Start of the current UTC day (Cloudflare resets at 00:00 UTC). */
export function utcDayStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function nextUtcMidnight(now = new Date()): Date {
  return new Date(utcDayStart(now).getTime() + 86_400_000);
}

/** Usage so far in a counter (for reports); null if the counter does not exist yet. */
export async function readCounter(db: Database, k: Pick<CounterKey, "provider" | "model" | "scope" | "window" | "windowStart">) {
  const [row] = await db.execute<{ used_requests: number; used_tokens: number; reserved_requests: number; reserved_tokens: number; limit_tokens: number | null }>(sql`
    SELECT used_requests, used_tokens, reserved_requests, reserved_tokens, limit_tokens FROM quota_counters
     WHERE provider = ${k.provider} AND model = ${k.model} AND scope = ${k.scope}
       AND "window" = ${k.window} AND window_start = ${k.windowStart.toISOString()}::timestamptz`);
  return row ?? null;
}

const PACIFIC = "America/Los_Angeles";

/** Offset of a time zone from UTC at an instant, in ms (positive east of UTC). */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Start of the current day in Pacific time (Gemini RPD resets at Pacific midnight); DST-aware. */
export function pacificDayStart(now = new Date()): Date {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const guess = Date.UTC(+p.year!, +p.month! - 1, +p.day!);
  // The offset at midnight itself (not now) decides the instant; re-check once for DST days.
  let start = guess - zoneOffsetMs(new Date(guess), PACIFIC);
  start = guess - zoneOffsetMs(new Date(start), PACIFIC);
  return new Date(start);
}

/** Next Pacific midnight (days are 23-25 hours long around DST changes). */
export function nextPacificMidnight(now = new Date()): Date {
  return pacificDayStart(new Date(pacificDayStart(now).getTime() + 36 * 3_600_000));
}

/** Start of the current UTC minute. */
export function minuteStart(now = new Date()): Date {
  return new Date(Math.floor(now.getTime() / 60_000) * 60_000);
}
