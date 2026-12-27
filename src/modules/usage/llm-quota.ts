import { sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";
import type { QuotaKey, QuotaPort } from "@/infrastructure/llm";
import { commitQuota, minuteStart, nextPacificMidnight, pacificDayStart, releaseQuota, reserveQuota, utcDayStart } from "./quota";

/**
 * Quota port for ModelRouter (plan §5): atomic reservations in
 * quota_counters. Gemini days end at Pacific midnight; per-IP days at UTC
 * midnight (plan §5.1); minutes are UTC minutes.
 */
export function llmQuotaPort(db: Database): QuotaPort {
  return {
    reserve: (input) => reserveQuota(db, input),
    commit: (id, actual) => commitQuota(db, id, actual),
    release: (id) => releaseQuota(db, id),
    dayFull: (keys, tokens) => dayFull(db, keys, tokens),
    minuteStart: (now) => minuteStart(now),
    dayStart: (now) => pacificDayStart(now),
    nextDayStart: (now) => nextPacificMidnight(now),
    ipDayStart: (now) => utcDayStart(now),
  };
}

/** True when a day-window counter has no room for one more request of this size. */
async function dayFull(db: Database, keys: QuotaKey[], tokens: number): Promise<boolean> {
  for (const k of keys.filter((x) => x.window === "day")) {
    const [row] = await db.execute<{ full: boolean }>(sql`
      SELECT (limit_requests IS NOT NULL AND used_requests + reserved_requests + 1 > limit_requests)
          OR (limit_tokens IS NOT NULL AND used_tokens + reserved_tokens + ${tokens} > limit_tokens) AS full
        FROM quota_counters
       WHERE provider = ${k.provider} AND model = ${k.model} AND scope = ${k.scope}
         AND "window" = 'day' AND window_start = ${k.windowStart.toISOString()}::timestamptz`);
    if (row?.full) return true;
  }
  return false;
}
