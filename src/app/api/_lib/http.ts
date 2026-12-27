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

/** Vercel sets x-forwarded-for itself; locally there is no proxy. */
export function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
}

/** Server-side dependencies for route handlers. */
export function deps() {
  const config = env();
  return { config, db: getDb(config.DATABASE_URL).db };
}
