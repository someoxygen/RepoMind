import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/infrastructure/db";

export type RateScope = "ask" | "repo_submit" | "index";
export interface RateWindow {
  window: "minute" | "day";
  max: number;
}

/** Plan §7 step 2. Checked before any GitHub request. */
export const REPO_SUBMIT_LIMITS: RateWindow[] = [
  { window: "minute", max: 5 },
  { window: "day", max: 20 },
];
/** New indexing jobs per IP per day (returning a ready snapshot does not count). */
export const NEW_INDEX_LIMITS: RateWindow[] = [{ window: "day", max: 3 }];

const DEV_SECRET = "repomind-dev-only-ip-hash-secret-not-for-production";

/** HMAC of the client IP; the raw IP is never stored (spec §12). Production requires IP_HASH_SECRET (env check). */
export function hashIp(ip: string, secret: string | undefined): string {
  return createHmac("sha256", secret ?? DEV_SECRET).update(ip).digest("hex");
}

function windowStart(w: RateWindow["window"], now: Date): Date {
  if (w === "minute") return new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

class Limited extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("rate limited");
  }
}

/**
 * Counts one hit in every window atomically. If any window would exceed its
 * maximum, nothing is counted and the call is refused.
 */
export async function hitRateLimit(
  db: Database,
  keyHash: string,
  scope: RateScope,
  windows: RateWindow[],
  now = new Date(),
): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }> {
  try {
    await db.transaction(async (tx) => {
      for (const w of windows) {
        const start = windowStart(w.window, now);
        const [row] = await tx.execute<{ count: number }>(sql`
          INSERT INTO rate_limits (key_hash, scope, "window", window_start, count)
          VALUES (${keyHash}, ${scope}, ${w.window}, ${start.toISOString()}::timestamptz, 1)
          ON CONFLICT (key_hash, scope, "window", window_start) DO UPDATE SET count = rate_limits.count + 1
          RETURNING count`);
        if (row!.count > w.max) {
          const end = start.getTime() + (w.window === "minute" ? 60_000 : 86_400_000);
          throw new Limited(Math.max(1, Math.ceil((end - now.getTime()) / 1000)));
        }
      }
    });
    return { allowed: true };
  } catch (error) {
    if (error instanceof Limited) return { allowed: false, retryAfterSeconds: error.retryAfterSeconds };
    throw error;
  }
}
