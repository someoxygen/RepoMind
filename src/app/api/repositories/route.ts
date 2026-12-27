import type { NextRequest } from "next/server";
import { submitRepositoryRequest, type SubmitRepositoryResponse } from "@/contracts/snapshots";
import { resolveProviders } from "@/infrastructure/config";
import { createLogger } from "@/infrastructure/logger";
import { submitRepository } from "@/modules/repository";
import { hashIp } from "@/modules/usage";
import { deps, jsonError, jsonOk, newRequestId } from "../_lib/http";

export const dynamic = "force-dynamic";

/** POST /api/repositories { url } -> { snapshotId, reused }. Rate-limited per IP before any GitHub request. */
export async function POST(request: NextRequest) {
  const requestId = newRequestId();
  const { config, db } = deps();
  const log = createLogger(config.LOG_LEVEL, { route: "POST /api/repositories", requestId });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("INVALID_REQUEST", 400, requestId);
  }
  const parsed = submitRepositoryRequest.safeParse(body);
  if (!parsed.success) return jsonError("INVALID_REQUEST", 400, requestId);

  try {
    const providers = resolveProviders(config);
    const result = await submitRepository(
      { db, repositories: providers.repositories, embeddings: providers.embeddings, indexingEnabled: config.INDEXING_ENABLED,
        limits: { submitPerMinute: config.QUOTA_IP_REPO_SUBMIT_PER_MIN, submitPerDay: config.QUOTA_IP_REPO_SUBMIT_PER_DAY, newIndexPerDay: config.QUOTA_IP_INDEX_PER_DAY },
      },
      parsed.data.url,
      hashIp(clientIp(request), config.IP_HASH_SECRET),
    );
    if (result.ok) {
      // Logged without the URL or IP.
      log.info("repository submitted", { reused: result.reused });
      return jsonOk<SubmitRepositoryResponse>({ snapshotId: result.snapshotId, reused: result.reused }, requestId, { status: result.reused ? 200 : 202 });
    }
    const retry = result.retryAfterSeconds === undefined ? undefined : { retryAfterSeconds: result.retryAfterSeconds };
    switch (result.code) {
      case "INVALID_URL":
        return jsonError("INVALID_REQUEST", 400, requestId, { reason: "invalid_url" });
      case "INDEXING_DISABLED":
        return jsonError("INDEXING_DISABLED", 403, requestId);
      case "RATE_LIMITED":
        return jsonError("RATE_LIMITED", 429, requestId, retry);
      case "REPO_NOT_FOUND":
        return jsonError("REPO_NOT_FOUND", 404, requestId);
      case "UPSTREAM_UNAVAILABLE":
        return jsonError("UPSTREAM_UNAVAILABLE", 503, requestId, retry);
    }
  } catch (error) {
    log.error("submit failed", { error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}

/** Vercel sets x-forwarded-for itself; locally there is no proxy. */
function clientIp(request: NextRequest): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
}
