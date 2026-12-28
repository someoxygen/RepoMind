import type { NextRequest } from "next/server";
import { type AskErrorCode, type AskEvent, askRequest } from "@/contracts/ask";
import { snapshotIdParam } from "@/contracts/snapshots";
import { resolveProviders } from "@/infrastructure/config";
import { createLogger } from "@/infrastructure/logger";
import { answerQuestion, buildRouter, getAnswerSnapshot } from "@/modules/answer";
import { hashIp, hitRateLimit, regionDecision } from "@/modules/usage";
import { clientIp, deps, newRequestId } from "../../../_lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/**
 * Live answers use Flash-Lite only (Stage 3B review): first text in ~1-5 s.
 * ASK_DEADLINE_MS (55 s) caps search, every model attempt and the stream
 * so the response ends inside this limit.
 */
export const maxDuration = 60;

const STATUS: Partial<Record<AskErrorCode, number>> = {
  INVALID_REQUEST: 400,
  NOT_FOUND: 404,
  SNAPSHOT_NOT_READY: 409,
  LIVE_ASK_DISABLED: 403,
  REGION_UNAVAILABLE: 451,
  RATE_LIMITED: 429,
  QUOTA_EXHAUSTED: 429,
  INTERNAL: 500,
};

function errorResponse(code: AskErrorCode, requestId: string, details?: { retryAfterSec?: number }) {
  return Response.json({ code, requestId, ...(details ? { details } : {}) }, { status: STATUS[code] ?? 500, headers: { "x-request-id": requestId, "cache-control": "no-store" } });
}

/**
 * POST /api/snapshots/:id/ask -> text/event-stream (plan §9.4).
 * Order: Zod -> snapshot -> live switch -> region -> IP quota -> search -> model.
 * Nothing reaches the embedding or LLM provider before the region check.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const started = Date.now();
  const { config, db } = deps();
  const log = createLogger(config.LOG_LEVEL, { route: "POST /ask", requestId });

  const params = snapshotIdParam.safeParse(await context.params);
  if (!params.success) return errorResponse("INVALID_REQUEST", requestId);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("INVALID_REQUEST", requestId);
  }
  const parsed = askRequest.safeParse(body);
  if (!parsed.success) return errorResponse("INVALID_REQUEST", requestId);

  const snapshot = await getAnswerSnapshot(db, params.data.id);
  if (!snapshot) return errorResponse("NOT_FOUND", requestId);
  if (snapshot.status !== "ready") return errorResponse("SNAPSHOT_NOT_READY", requestId);
  if (!config.LIVE_ASK_ENABLED) return errorResponse("LIVE_ASK_DISABLED", requestId);

  const region = regionDecision(config.REGION_CHECK, request.headers.get("x-vercel-ip-country"));
  if (!region.allowed) {
    log.info("region refused", { reason: region.reason });
    return errorResponse("REGION_UNAVAILABLE", requestId);
  }

  const ipHash = hashIp(clientIp(request, config.TRUSTED_PROXY), config.IP_HASH_SECRET);
  const limit = await hitRateLimit(db, ipHash, "ask", [{ window: "day", max: config.QUOTA_IP_ASK_PER_DAY }]);
  if (!limit.allowed) return errorResponse("RATE_LIMITED", requestId, { retryAfterSec: limit.retryAfterSeconds });

  const providers = resolveProviders(config);
  const router = buildRouter(config, db, providers.llm);
  const encoder = new TextEncoder();
  const events = answerQuestion(
    { db, router, embeddings: providers.embeddings, neuronsPerDay: config.QUOTA_CF_NEURONS_PER_DAY, expansion: config.QUERY_EXPANSION, context: { budgetTokens: config.LLM_CONTEXT_TOKENS }, log },
    { snapshot, question: parsed.data.question, history: parsed.data.history, requestId, signal: request.signal, deadlineAt: new Date(started + config.ASK_DEADLINE_MS) },
  );

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await events.next();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(sse(value)));
      } catch (error) {
        // The browser went away (stop, closed tab): nothing to report and nowhere to write.
        if (request.signal.aborted) return;
        log.error("ask stream failed", { error: error instanceof Error ? error.name : "unknown" });
        try {
          controller.enqueue(encoder.encode(sse({ type: "error", code: "INTERNAL", requestId })));
          controller.close();
        } catch {
          /* stream already closed */
        }
      }
    },
    async cancel() {
      // Browser closed or pressed stop: request.signal aborts the provider call.
      await events.return(undefined);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-request-id": requestId, "x-accel-buffering": "no" },
  });
}

function sse(event: AskEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}
