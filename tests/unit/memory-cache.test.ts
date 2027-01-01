import { describe, expect, it } from "vitest";
import { MemoryCache } from "@/infrastructure/cache";
import { isConnectionError, withReadRetry } from "@/infrastructure/db";

const clock = () => {
  let t = 0;
  return { now: () => t, advance: (ms: number) => (t += ms) };
};
const always = { cacheable: () => true };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("MemoryCache", () => {
  it("serves a fresh value without loading again", async () => {
    const c = new MemoryCache({ maxEntries: 10, maxBytes: 1e6, freshMs: 1000 });
    let loads = 0;
    const load = async () => ++loads;
    expect(await c.get("k", load, always)).toBe(1);
    expect(await c.get("k", load, always)).toBe(1);
    expect(loads).toBe(1);
  });

  it("runs one load for concurrent requests of a key", async () => {
    const c = new MemoryCache({ maxEntries: 10, maxBytes: 1e6, freshMs: 1000 });
    let loads = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const load = async () => {
      loads++;
      await gate;
      return "v";
    };
    const all = Promise.all(Array.from({ length: 20 }, () => c.get("k", load, always)));
    release();
    expect(await all).toEqual(Array(20).fill("v"));
    expect(loads).toBe(1);
  });

  it("never stores errors or values that are not cacheable", async () => {
    const c = new MemoryCache({ maxEntries: 10, maxBytes: 1e6, freshMs: 1000 });
    await expect(c.get("e", async () => Promise.reject(new Error("db down")), always)).rejects.toThrow("db down");
    expect(await c.get("e", async () => "ok", always)).toBe("ok");
    let loads = 0;
    const missing = async () => (loads++, null);
    await c.get("n", missing, { cacheable: (v) => v !== null });
    await c.get("n", missing, { cacheable: (v) => v !== null });
    expect(loads).toBe(2);
  });

  it("returns the stale value at once and refreshes it in the background", async () => {
    const t = clock();
    const c = new MemoryCache({ maxEntries: 10, maxBytes: 1e6, freshMs: 1000, now: t.now });
    let version = 1;
    let loads = 0;
    const load = async () => (loads++, version);
    await c.get("k", load, always);
    version = 2;
    t.advance(1001);
    expect(await c.get("k", load, always)).toBe(1);
    await tick();
    expect(loads).toBe(2);
    expect(await c.get("k", load, always)).toBe(2);
    expect(c.stats()).toMatchObject({ staleHits: 1, hits: 1 });
  });

  it("keeps the stale value when the refresh fails, and drops it when the value is gone", async () => {
    const t = clock();
    const errors: string[] = [];
    const c = new MemoryCache({ maxEntries: 10, maxBytes: 1e6, freshMs: 1000, now: t.now, onRefreshError: (k) => errors.push(k) });
    await c.get("k", async () => "old", { cacheable: (v) => v !== null });
    t.advance(1001);
    expect(await c.get("k", async () => Promise.reject(new Error("db down")), { cacheable: (v) => v !== null })).toBe("old");
    await tick();
    expect(errors).toEqual(["k"]);
    expect(await c.get("k", async () => "never", { cacheable: (v) => v !== null })).toBe("old");
    await tick();
    expect(await c.get("k", async () => null as string | null, { cacheable: (v) => v !== null })).toBe("never");
    t.advance(1001);
    expect(await c.get("k", async () => null as string | null, { cacheable: (v) => v !== null })).toBe("never");
    await tick();
    expect(c.stats().entries).toBe(0);
  });

  it("evicts the least recently used entries by count and by bytes", async () => {
    const c = new MemoryCache({ maxEntries: 2, maxBytes: 1e6, freshMs: 1000 });
    await c.get("a", async () => 1, always);
    await c.get("b", async () => 2, always);
    await c.get("a", async () => 1, always);
    await c.get("c", async () => 3, always);
    let loads = 0;
    await c.get("b", async () => (loads++, 2), always);
    expect(loads).toBe(1);

    const small = new MemoryCache({ maxEntries: 100, maxBytes: 4000, freshMs: 1000 });
    // Each value is ~1,000 bytes (JSON length x 2): five do not fit in 4,000.
    for (const k of ["v", "w", "x", "y", "z"]) await small.get(k, async () => "v".repeat(498), always);
    expect(small.stats().bytes).toBeLessThanOrEqual(4000);
    expect(small.stats().entries).toBe(4);
    // A value over a quarter of the budget is returned but not stored.
    expect(await small.get("big", async () => "v".repeat(2000), always)).toHaveLength(2000);
    expect(small.stats().entries).toBe(4);
  });
});

describe("withReadRetry", () => {
  const conn = Object.assign(new Error("connect"), { code: "CONNECT_TIMEOUT" });
  it("retries connection errors twice, then gives up", async () => {
    const waits: number[] = [];
    let calls = 0;
    await expect(withReadRetry(async () => (calls++, Promise.reject(conn)), { sleep: async (ms) => void waits.push(ms) })).rejects.toBe(conn);
    expect(calls).toBe(3);
    expect(waits).toEqual([500, 2000]);
  });

  it("succeeds when the database answers on a later attempt", async () => {
    let calls = 0;
    expect(await withReadRetry(async () => (++calls < 3 ? Promise.reject(conn) : "row"), { sleep: async () => {} })).toBe("row");
  });

  it("never retries other errors", async () => {
    let calls = 0;
    const sqlError = Object.assign(new Error("syntax"), { code: "42601" });
    await expect(withReadRetry(async () => (calls++, Promise.reject(sqlError)), { sleep: async () => {} })).rejects.toBe(sqlError);
    expect(calls).toBe(1);
  });

  it("starts no attempt past the total time limit", async () => {
    let t = 0;
    let calls = 0;
    const slow = async () => {
      calls++;
      t += 10_000;
      throw conn;
    };
    await expect(withReadRetry(slow, { now: () => t, sleep: async (ms) => void (t += ms), totalMs: 15_000 })).rejects.toBe(conn);
    expect(calls).toBe(2);
  });

  it("knows connection errors", () => {
    for (const code of ["ECONNREFUSED", "CONNECTION_CLOSED", "57P03", "08006"]) expect(isConnectionError({ code })).toBe(true);
    for (const code of ["23505", "42P01", undefined]) expect(isConnectionError({ code })).toBe(false);
    // Drizzle wraps the driver error.
    expect(isConnectionError(new Error("Failed query: select 1", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) }))).toBe(true);
    expect(isConnectionError(new Error("Failed query: insert", { cause: { code: "23505" } }))).toBe(false);
  });
});
