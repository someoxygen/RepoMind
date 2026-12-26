import { z } from "zod";

/** Shared by the route handler (output) and the client (parsing the response). */
export const SNAPSHOT_STATUSES = ["queued", "downloading", "parsing", "embedding", "analyzing", "ready", "failed"] as const;
export const INDEX_STAGES = ["downloading", "parsing", "embedding", "analyzing"] as const;

export const snapshotIdParam = z.object({ id: z.uuid() });

export const snapshotStatusResponse = z.object({
  id: z.uuid(),
  repository: z.object({ owner: z.string(), name: z.string(), isDemo: z.boolean() }),
  commitSha: z.string(),
  status: z.enum(SNAPSHOT_STATUSES),
  lastCompletedStage: z.enum(INDEX_STAGES).nullable(),
  errorCode: z.string().nullable(),
  isFake: z.boolean(),
  createdAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
  job: z
    .object({
      status: z.enum(["queued", "running", "done", "failed"]),
      stage: z.enum(INDEX_STAGES).nullable(),
      progress: z.number().int().min(0).max(100),
      attempts: z.number().int().nonnegative(),
      errorCode: z.string().nullable(),
    })
    .nullable(),
});
export type SnapshotStatusResponse = z.infer<typeof snapshotStatusResponse>;

export const healthResponse = z.object({
  status: z.enum(["ok", "degraded"]),
  db: z.enum(["ok", "error"]),
  profile: z.enum(["fake", "free", "paid"]),
});
export type HealthResponse = z.infer<typeof healthResponse>;
