/**
 * Retries a read-only query when the connection failed, e.g. while Neon wakes
 * from scale-to-zero. Never use it for writes: a write may have reached the
 * server before the connection broke.
 */
export interface ReadRetryOptions {
  /** Waits before the 2nd and 3rd attempt. */
  delaysMs?: number[];
  /** No new attempt starts after this much time since the first one. */
  totalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  // Server starting or shutting down (Neon compute waking or being replaced).
  "57P01",
  "57P02",
  "57P03",
]);

/** Drizzle wraps driver errors (DrizzleQueryError): the code sits on a cause. */
export function isConnectionError(error: unknown): boolean {
  for (let e = error, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && (CONNECTION_CODES.has(code) || code.startsWith("08"))) return true;
  }
  return false;
}

export async function withReadRetry<T>(read: () => Promise<T>, options: ReadRetryOptions = {}): Promise<T> {
  const delays = options.delaysMs ?? [500, 2000];
  const totalMs = options.totalMs ?? 15_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const started = now();
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      const delay = delays[attempt];
      if (!isConnectionError(error) || delay === undefined || now() - started + delay >= totalMs) throw error;
      await sleep(delay);
    }
  }
}
