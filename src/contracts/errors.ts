import { z } from "zod";

/** Single API error shape. The UI translates `code`; the API never returns prose. */
export const API_ERROR_CODES = ["INVALID_REQUEST", "NOT_FOUND", "INTERNAL", "INDEXING_DISABLED", "RATE_LIMITED", "REPO_NOT_FOUND", "UPSTREAM_UNAVAILABLE"] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const apiErrorSchema = z.object({
  code: z.enum(API_ERROR_CODES),
  requestId: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;
