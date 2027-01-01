import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { ApiError, ApiErrorCode } from "@/contracts/errors";
import { env } from "@/infrastructure/config";
import { MemoryCache } from "@/infrastructure/cache";
import { getDb } from "@/infrastructure/db";
import { createLogger } from "@/infrastructure/logger";
import { createSnapshotReads, type SnapshotReads } from "@/modules/reads";

export function newRequestId(): string {
  return randomUUID();
}

export function jsonError(code: ApiErrorCode, status: number, requestId: string, details?: Record<string, unknown>) {
  const body: ApiError = { code, requestId, ...(details ? { details } : {}) };
  return NextResponse.json(body, { status, headers: { "x-request-id": requestId, "cache-control": "no-store" } });
}

export function jsonOk<T>(body: T, requestId: string, init: { status?: number; cacheControl?: string } = {}) {
  return NextResponse.json(body, {
    status: init.status ?? 200,
    headers: { "x-request-id": requestId, "cache-control": init.cacheControl ?? "no-store" },
  });
}

/**
 * Client address for per-IP limits. Forwarding headers are client-controlled
 * unless a proxy we trust overwrites them. With TRUSTED_PROXY=northflank only
 * X-Envoy-External-Address is read: Northflank's Envoy proxy sets it and
 * replaces a value sent by the client. X-Forwarded-For and X-Real-IP are never
 * read (a client can prepend to them). Without a trusted proxy every request
 * shares one bucket: a forged header can never buy a fresh quota.
 */
export function clientIp(request: Request, trustedProxy: "northflank" | "none"): string {
  if (trustedProxy !== "northflank") return "direct";
  const ip = request.headers.get("x-envoy-external-address")?.trim();
  return ip && /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : "unknown";
}

/**
 * Data cache for the live image (DEPLOY_ENV production or test): about 48 MB of
 * JSON at most, fresh for 10 minutes, then served stale while it refreshes.
 * Local development and the e2e server run without it.
 */
const CACHE = { maxEntries: 2_000, maxBytes: 48 * 1024 * 1024, freshMs: 10 * 60 * 1000 };

const globalForReads = globalThis as unknown as { __repomindReads?: SnapshotReads };

/** Server-side dependencies for route handlers. */
export function deps() {
  const config = env();
  const { db } = getDb(config.DATABASE_URL);
  globalForReads.__repomindReads ??= createSnapshotReads(
    db,
    config.DEPLOY_ENV
      ? new MemoryCache({ ...CACHE, onRefreshError: (_key, error) => createLogger(config.LOG_LEVEL).warn("cache refresh failed", { error: error instanceof Error ? error.name : "unknown" }) })
      : null,
  );
  return { config, db, reads: globalForReads.__repomindReads };
}
