import { z } from "zod";

/**
 * POST /api/snapshots/:id/ask (plan §9.4). The browser keeps the history in
 * sessionStorage and sends it back; the server treats it as untrusted text
 * (caps it, strips markers, never uses it as model turns).
 */
export const ASK_MAX_QUESTION_CHARS = 1_000;
export const ASK_MAX_HISTORY = 12;

export const askHistoryItem = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(8_000),
  /** Files cited in that answer; only used as search hints after checking they exist. */
  paths: z.array(z.string().max(512)).max(12).optional(),
});
export type AskHistoryItem = z.infer<typeof askHistoryItem>;

export const askRequest = z.object({
  question: z.string().trim().min(2).max(ASK_MAX_QUESTION_CHARS),
  history: z.array(askHistoryItem).max(ASK_MAX_HISTORY).default([]),
  /** UI language; the answer language follows the question. */
  locale: z.enum(["tr", "en"]).optional(),
});
export type AskRequest = z.infer<typeof askRequest>;

export const citationSchema = z.object({
  id: z.string(),
  path: z.string(),
  startLine: z.number().int(),
  endLine: z.number().int(),
  /** GitHub blob URL pinned to the snapshot commit. */
  url: z.string(),
});
export type Citation = z.infer<typeof citationSchema>;

export const ASK_ERROR_CODES = [
  "INVALID_REQUEST",
  "NOT_FOUND",
  "SNAPSHOT_NOT_READY",
  "LIVE_ASK_DISABLED",
  "REGION_UNAVAILABLE",
  "RATE_LIMITED",
  "QUOTA_EXHAUSTED",
  "STREAM_INTERRUPTED",
  "ANSWER_BLOCKED",
  "UPSTREAM_UNAVAILABLE",
  "INTERNAL",
] as const;
export type AskErrorCode = (typeof ASK_ERROR_CODES)[number];

export type AskEvent =
  | { type: "status"; stage: "searching" | "generating"; model?: string }
  | { type: "delta"; text: string }
  | { type: "citation"; citation: Citation }
  | {
      type: "done";
      model: string;
      noEvidence: boolean;
      /** Output limit reached; the answer may be cut. */
      incomplete: boolean;
      usage: { inputTokens: number; outputTokens: number; thoughtTokens: number };
      timings: { searchMs: number; firstTextMs: number | null; totalMs: number };
      fallback: { model: string; reason: string }[];
    }
  | { type: "error"; code: AskErrorCode; requestId: string; details?: { retryAfterSec?: number; partial?: boolean } };

export const askEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("status"), stage: z.enum(["searching", "generating"]), model: z.string().optional() }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("citation"), citation: citationSchema }),
  z.object({
    type: z.literal("done"),
    model: z.string(),
    noEvidence: z.boolean(),
    incomplete: z.boolean(),
    usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), thoughtTokens: z.number() }),
    timings: z.object({ searchMs: z.number(), firstTextMs: z.number().nullable(), totalMs: z.number() }),
    fallback: z.array(z.object({ model: z.string(), reason: z.string() })),
  }),
  z.object({ type: z.literal("error"), code: z.enum(ASK_ERROR_CODES), requestId: z.string(), details: z.object({ retryAfterSec: z.number().optional(), partial: z.boolean().optional() }).optional() }),
]);

/** File for the code panel: GET /api/snapshots/:id/files?path= */
export const snapshotFileResponse = z.object({
  path: z.string(),
  language: z.string().nullable(),
  content: z.string(),
  lineCount: z.number().int(),
  commitSha: z.string(),
  url: z.string(),
});
export type SnapshotFileResponse = z.infer<typeof snapshotFileResponse>;

/** Pinned GitHub link; each path segment is encoded (paths are byte-exact). */
export function githubBlobUrl(owner: string, name: string, sha: string, path: string, lines?: { start: number; end: number }): string {
  const p = path.split("/").map(encodeURIComponent).join("/");
  const anchor = lines ? (lines.start === lines.end ? `#L${lines.start}` : `#L${lines.start}-L${lines.end}`) : "";
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/blob/${sha}/${p}${anchor}`;
}

/** Saved answers (demo_questions) shown when live answers are not available. */
export const savedAnswersResponse = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      question: z.object({ tr: z.string(), en: z.string() }),
      answer: z.object({ tr: z.string(), en: z.string() }).nullable(),
      citations: z.array(citationSchema),
      model: z.string().nullable(),
      /** model: saved model output; reviewed: prepared and reviewed by hand (shown with its own label). */
      origin: z.enum(["model", "reviewed"]),
    }),
  ),
});
export type SavedAnswersResponse = z.infer<typeof savedAnswersResponse>;
