import { sql } from "drizzle-orm";
import { type Database, withReadRetry } from "@/infrastructure/db";
import { DEMO_REPOSITORIES } from "@/modules/repository";

/** What is known about a demo repository's best snapshot: a ready one if there is any, else the newest. */
export type DemoState = "ready" | "indexing" | "failed" | "missing";

export interface DemoSnapshot {
  owner: string;
  name: string;
  language: string;
  state: DemoState;
  /** Set only when state is "ready". */
  snapshotId: string | null;
}

/** "unknown": the database did not answer; never shown as "not indexed". */
export type DemoCard = Omit<DemoSnapshot, "state"> & { state: DemoState | "unknown" };

/** One query for all demo repositories, in the order of DEMO_REPOSITORIES. */
export async function loadDemoSnapshots(db: Database): Promise<DemoSnapshot[]> {
  const names = DEMO_REPOSITORIES.map((d) => `${d.owner}/${d.name}`.toLowerCase());
  const rows = await withReadRetry(() =>
    db.execute<{ repo: string; id: string; status: string }>(sql`
      SELECT DISTINCT ON (r.id) lower(r.owner || '/' || r.name) AS repo, s.id, s.status
        FROM repositories r JOIN snapshots s ON s.repository_id = r.id
       WHERE lower(r.owner || '/' || r.name) IN (${sql.join(names.map((n) => sql`${n}`), sql`, `)})
       ORDER BY r.id, (s.status = 'ready') DESC, s.ready_at DESC NULLS LAST, s.created_at DESC`),
  );
  const byRepo = new Map(rows.map((r) => [r.repo, r]));
  return DEMO_REPOSITORIES.map((d, i) => {
    const row = byRepo.get(names[i]!);
    const state: DemoState = !row ? "missing" : row.status === "ready" || row.status === "failed" ? row.status : "indexing";
    return { ...d, state, snapshotId: state === "ready" ? row!.id : null };
  });
}

/**
 * Demo cards of the home page. Never throws and never waits longer than
 * `timeoutMs`: without an answer every card is "unknown". A read that is only
 * slow (Neon waking up) keeps going and fills the cache for the next visitor.
 */
export async function demoCards(
  reads: { demos(): Promise<DemoSnapshot[]> },
  options: { timeoutMs?: number; onError?: (error: unknown) => void } = {},
): Promise<DemoCard[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("demo snapshots: timed out")), options.timeoutMs ?? 5_000);
    });
    return await Promise.race([reads.demos(), timeout]);
  } catch (error) {
    options.onError?.(error);
    return DEMO_REPOSITORIES.map((d) => ({ ...d, state: "unknown", snapshotId: null }));
  } finally {
    clearTimeout(timer);
  }
}
