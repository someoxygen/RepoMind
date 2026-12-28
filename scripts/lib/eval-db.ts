import { sql } from "drizzle-orm";
import type { Citation } from "@/contracts/ask";
import type { Database } from "@/infrastructure/db";

/** Latest ready real-embedding snapshot of a demo repo at a commit prefix. */
export async function snapshotFor(db: Database, repo: string, sha: string): Promise<string> {
  const [owner, name] = repo.split("/");
  const [row] = await db.execute<{ id: string }>(sql`
    SELECT s.id FROM snapshots s JOIN repositories r ON r.id = s.repository_id
     WHERE lower(r.owner) = lower(${owner}) AND lower(r.name) = lower(${name}) AND s.commit_sha LIKE ${`${sha}%`}
       AND s.status = 'ready' AND s.index_version LIKE 'v1|cloudflare:%' ORDER BY s.ready_at DESC LIMIT 1`);
  if (!row) throw new Error(`no ready real-embedding snapshot for ${repo}@${sha}`);
  return row.id;
}

/**
 * A citation is valid when its file is in the snapshot, the lines exist and a
 * chunk with exactly those lines exists. Returns the cited code when valid.
 */
export async function checkCitation(db: Database, snapshotId: string, c: Pick<Citation, "path" | "startLine" | "endLine">): Promise<{ valid: boolean; problem?: string; code: string | null }> {
  const [f] = await db.execute<{ id: string; line_count: number }>(sql`SELECT id, line_count FROM files WHERE snapshot_id = ${snapshotId} AND path = ${c.path}`);
  if (!f) return { valid: false, problem: "file not in snapshot", code: null };
  if (c.startLine < 1 || c.endLine > f.line_count || c.endLine < c.startLine) return { valid: false, problem: `lines ${c.startLine}-${c.endLine} outside 1-${f.line_count}`, code: null };
  const [chunk] = await db.execute<{ content: string }>(sql`SELECT content FROM chunks WHERE snapshot_id = ${snapshotId} AND file_id = ${f.id} AND start_line = ${c.startLine} AND end_line = ${c.endLine} LIMIT 1`);
  return chunk ? { valid: true, code: chunk.content } : { valid: false, problem: "no chunk with these lines", code: null };
}
