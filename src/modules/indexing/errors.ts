/** An error that retrying cannot fix (plan §7.6). The code is shown to users, translated. */
export class PermanentIndexError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "PermanentIndexError";
  }
}

/** Embedding quota is used up; the job waits until the provider's day resets (does not cost an attempt). */
export class QuotaDeferredError extends Error {
  constructor(public readonly resumeAt: Date) {
    super("embedding quota exhausted");
    this.name = "QuotaDeferredError";
  }
}

export const PERMANENT_ERROR_CODES = [
  "ARCHIVE_TOO_LARGE",
  "UNPACKED_TOO_LARGE",
  "TOO_MANY_FILES",
  "TEXT_TOO_LARGE",
  "ARCHIVE_INVALID",
  "REPO_NOT_FOUND",
  "EMBEDDING_INPUT_TOO_LONG",
  "EMBEDDING_DIMENSION_MISMATCH",
  "MAX_ATTEMPTS",
  "SNAPSHOT_MISSING",
] as const;

/**
 * Codes for which resubmitting the same commit does not requeue the snapshot
 * (plan §7.6): the input itself is the problem. MAX_ATTEMPTS and transient
 * failures are retried from `last_completed_stage`.
 */
const NOT_RESUBMITTABLE = new Set<string>(["ARCHIVE_TOO_LARGE", "UNPACKED_TOO_LARGE", "TOO_MANY_FILES", "TEXT_TOO_LARGE", "ARCHIVE_INVALID", "REPO_NOT_FOUND", "EMBEDDING_INPUT_TOO_LONG", "EMBEDDING_DIMENSION_MISMATCH"]);

export function isResubmittable(code: string | null): boolean {
  return !NOT_RESUBMITTABLE.has(code ?? "");
}
