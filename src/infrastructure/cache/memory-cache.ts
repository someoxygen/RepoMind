/**
 * Small in-process cache for read-only demo data (Stage 6, Northflank).
 *
 * - LRU, bounded by entry count and by approximate bytes (JSON length).
 * - Fresh for `freshMs`; after that the stale value is returned at once and
 *   refreshed in the background. A failed refresh keeps the stale value; a
 *   refresh whose result is not cacheable (e.g. the snapshot is gone) drops it.
 * - Concurrent requests for one key share one load (single flight).
 * - Only values accepted by `cacheable` are stored: errors, "not found" and
 *   snapshots that are not ready are never cached.
 * No timers: nothing runs unless a request asks for a key, so it never keeps
 * the database awake by itself.
 */
export interface MemoryCacheOptions {
  maxEntries: number;
  maxBytes: number;
  freshMs: number;
  now?: () => number;
  /** Background refresh failures (the stale value stays). */
  onRefreshError?: (key: string, error: unknown) => void;
}

export interface CacheReadOptions<T> {
  cacheable: (value: T) => boolean;
  freshMs?: number;
}

interface Entry {
  value: unknown;
  bytes: number;
  storedAt: number;
  freshMs: number;
}

export interface CacheStats {
  entries: number;
  bytes: number;
  hits: number;
  staleHits: number;
  misses: number;
  loads: number;
  refreshErrors: number;
}

export class MemoryCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private bytes = 0;
  private readonly counters = { hits: 0, staleHits: 0, misses: 0, loads: 0, refreshErrors: 0 };
  private readonly now: () => number;

  constructor(private readonly options: MemoryCacheOptions) {
    this.now = options.now ?? Date.now;
  }

  async get<T>(key: string, load: () => Promise<T>, read: CacheReadOptions<T>): Promise<T> {
    const entry = this.entries.get(key);
    if (entry) {
      // Most recently used goes to the end.
      this.entries.delete(key);
      this.entries.set(key, entry);
      if (this.now() - entry.storedAt < entry.freshMs) {
        this.counters.hits++;
        return entry.value as T;
      }
      this.counters.staleHits++;
      if (!this.inflight.has(key)) {
        void this.load(key, load, read).catch((error: unknown) => {
          this.counters.refreshErrors++;
          this.options.onRefreshError?.(key, error);
        });
      }
      return entry.value as T;
    }
    this.counters.misses++;
    return ((this.inflight.get(key) as Promise<T> | undefined) ?? this.load(key, load, read));
  }

  private load<T>(key: string, load: () => Promise<T>, read: CacheReadOptions<T>): Promise<T> {
    this.counters.loads++;
    const p = (async () => {
      try {
        const value = await load();
        if (read.cacheable(value)) this.store(key, value, read.freshMs ?? this.options.freshMs);
        else this.delete(key);
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  private store(key: string, value: unknown, freshMs: number) {
    const bytes = approxBytes(value);
    this.delete(key);
    // One value larger than a quarter of the budget would evict everything else.
    if (bytes > this.options.maxBytes / 4) return;
    this.entries.set(key, { value, bytes, storedAt: this.now(), freshMs });
    this.bytes += bytes;
    for (const [oldest, e] of this.entries) {
      if (this.entries.size <= this.options.maxEntries && this.bytes <= this.options.maxBytes) break;
      this.entries.delete(oldest);
      this.bytes -= e.bytes;
    }
  }

  delete(key: string) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.bytes -= e.bytes;
  }

  clear() {
    this.entries.clear();
    this.bytes = 0;
  }

  stats(): CacheStats {
    return { entries: this.entries.size, bytes: this.bytes, ...this.counters };
  }
}

function approxBytes(value: unknown): number {
  try {
    return (JSON.stringify(value) ?? "").length * 2;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
