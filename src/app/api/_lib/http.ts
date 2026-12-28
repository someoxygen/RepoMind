import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { ApiError, ApiErrorCode } from "@/contracts/errors";
import { env } from "@/infrastructure/config";
import { getDb } from "@/infrastructure/db";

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
 * unless a proxy we trust overwrites them, so they are read only with
 * TRUSTED_PROXY=vercel (Vercel sets x-real-ip and x-forwarded-for itself).
 * Without a trusted proxy every request shares one bucket: a forged header can
 * never buy a fresh quota.
 */
export function clientIp(request: Request, trustedProxy: "vercel" | "none"): string {
  if (trustedProxy !== "vercel") return "direct";
  const ip = request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return ip && /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : "unknown";
}

/** Server-side dependencies for route handlers. */
export function deps() {
  const config = env();
  return { config, db: getDb(config.DATABASE_URL).db };
}
