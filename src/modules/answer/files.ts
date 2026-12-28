import { sql } from "drizzle-orm";
import { githubBlobUrl, type SavedAnswersResponse, type SnapshotFileResponse, savedAnswersResponse } from "@/contracts/ask";
import type { Database } from "@/infrastructure/db";
import type { AnswerSnapshot } from "./answer";
import { CONTROL_CHARS } from "./paths";

/** Ready snapshot with its repository, or null. */
export async function getAnswerSnapshot(db: Database, snapshotId: string): Promise<(AnswerSnapshot & { status: string }) | null> {
  const [row] = await db.execute<{ id: string; owner: string; name: string; commit_sha: string; status: string }>(sql`
    SELECT s.id, r.owner, r.name, s.commit_sha, s.status FROM snapshots s JOIN repositories r ON r.id = s.repository_id WHERE s.id = ${snapshotId}`);
  return row ? { id: row.id, owner: row.owner, name: row.name, commitSha: row.commit_sha, status: row.status } : null;
}

/** One indexed file of a snapshot (code panel). The path is matched byte-exact. */
export async function getSnapshotFile(db: Database, snapshotId: string, path: string): Promise<SnapshotFileResponse | null> {
  // Indexed paths never contain control characters (archive rules); a NUL would make Postgres throw.
  if (CONTROL_CHARS.test(path)) return null;
  const [row] = await db.execute<{ path: string; language: string | null; content: string; line_count: number; commit_sha: string; owner: string; name: string }>(sql`
    SELECT f.path, f.language, f.content, f.line_count, s.commit_sha, r.owner, r.name
      FROM files f JOIN snapshots s ON s.id = f.snapshot_id JOIN repositories r ON r.id = s.repository_id
     WHERE f.snapshot_id = ${snapshotId} AND f.path = ${path}`);
  if (!row) return null;
  return { path: row.path, language: row.language, content: row.content, lineCount: row.line_count, commitSha: row.commit_sha, url: githubBlobUrl(row.owner, row.name, row.commit_sha, row.path) };
}

/** Saved demo answers of a snapshot, in position order (filled by `pnpm demo:publish`, Stage 5). */
export async function getSavedAnswers(db: Database, snapshotId: string): Promise<SavedAnswersResponse> {
  const rows = await db.execute<{ id: string; question: { tr: string; en: string }; saved_answer: { tr: string; en: string } | null; citations: unknown[]; answer_model: string | null; answer_origin: "model" | "reviewed" }>(sql`
    SELECT id, question, saved_answer, citations, answer_model, answer_origin FROM demo_questions WHERE snapshot_id = ${snapshotId} ORDER BY position`);
  return savedAnswersResponse.parse({
    items: rows.map((r) => ({ id: r.id, question: r.question, answer: r.saved_answer, citations: r.citations, model: r.answer_model, origin: r.answer_origin })),
  });
}
