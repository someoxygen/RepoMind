import type { ArchitectureResponse, EdgeImportsResponse, SummaryResponse } from "@/contracts/architecture";
import type { SavedAnswersResponse, SnapshotFileResponse } from "@/contracts/ask";
import type { MemoryCache } from "@/infrastructure/cache";
import { type Database, withReadRetry } from "@/infrastructure/db";
import { getSavedAnswers, getSnapshotFile } from "@/modules/answer";
import { getArchitecture, getEdgeImports, getSummary } from "@/modules/architecture";
import { type SnapshotStatusView, getSnapshotStatus } from "@/modules/indexing";
import { type DemoSnapshot, loadDemoSnapshots } from "./demo-snapshots";

/**
 * Read-only data behind the snapshot pages (Stage 6). With a cache (live
 * image) a ready snapshot's data is served from memory; without one (local
 * development, worker, tests) every call goes to the database as before.
 * Every read retries connection errors (Neon waking up); writes never do.
 */
export interface SnapshotReads {
  /** State of every demo repository, for the home page and the warm-up. */
  demos(): Promise<DemoSnapshot[]>;
  status(id: string): Promise<SnapshotStatusView | null>;
  summary(id: string): Promise<SummaryResponse | null>;
  architecture(id: string): Promise<ArchitectureResponse>;
  edge(id: string, from: string, to: string): Promise<EdgeImportsResponse | null>;
  file(id: string, path: string): Promise<SnapshotFileResponse | null>;
  savedAnswers(id: string): Promise<SavedAnswersResponse>;
}

/** File contents change only with a new snapshot: kept fresh longer. */
const FILE_FRESH_MS = 60 * 60 * 1000;

export function createSnapshotReads(db: Database, cache: MemoryCache | null): SnapshotReads {
  const read = <T>(fn: () => Promise<T>) => withReadRetry(fn);
  const loadStatus = (id: string) => read(() => getSnapshotStatus(db, id));

  if (!cache) {
    return {
      demos: () => loadDemoSnapshots(db),
      status: loadStatus,
      summary: (id) => read(() => getSummary(db, id)),
      architecture: (id) => read(() => getArchitecture(db, id)),
      edge: (id, from, to) => read(() => getEdgeImports(db, id, from, to)),
      file: (id, path) => read(() => getSnapshotFile(db, id, path)),
      savedAnswers: (id) => read(() => getSavedAnswers(db, id)),
    };
  }

  // Only ready snapshots are cached; a queued or failed one changes, a missing one may appear.
  const status = (id: string) => cache.get(`status:${id}`, () => loadStatus(id), { cacheable: (s) => s?.status === "ready" });
  async function ofReady<T>(id: string, key: string, load: () => Promise<T>, freshMs?: number): Promise<T> {
    const s = await status(id);
    if (s?.status !== "ready") return read(load);
    return cache!.get(`${key}:${id}`, () => read(load), { cacheable: (v) => v !== null && v !== undefined, freshMs });
  }

  return {
    // Stored only while every demo is ready: a missing or unfinished one may change at any time.
    demos: () => cache.get("demos", () => loadDemoSnapshots(db), { cacheable: (ds) => ds.every((d) => d.state === "ready") }),
    status,
    summary: (id) => ofReady(id, "summary", () => getSummary(db, id)),
    architecture: (id) => ofReady(id, "architecture", () => getArchitecture(db, id)),
    edge: (id, from, to) => ofReady(id, `edge:${from}>${to}`, () => getEdgeImports(db, id, from, to)),
    file: (id, path) => ofReady(id, `file:${path}`, () => getSnapshotFile(db, id, path), FILE_FRESH_MS),
    savedAnswers: (id) => ofReady(id, "answers", () => getSavedAnswers(db, id)),
  };
}

/**
 * Loads the main data of the demo snapshots once (at start-up, in the
 * background). Failures are reported and otherwise ignored: the server is
 * already up, and the next request loads what is missing.
 */
export async function warmDemoSnapshots(reads: SnapshotReads): Promise<{ snapshots: number }> {
  const ids = (await reads.demos()).flatMap((d) => (d.snapshotId ? [d.snapshotId] : []));
  for (const id of ids) {
    await reads.status(id);
    await Promise.all([reads.summary(id), reads.architecture(id), reads.savedAnswers(id)]);
  }
  return { snapshots: ids.length };
}
