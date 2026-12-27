import { snapshotIdParam } from "@/contracts/snapshots";
import { createLogger } from "@/infrastructure/logger";
import { getSummary } from "@/modules/architecture";
import { deps, jsonError, jsonOk, newRequestId } from "../../../_lib/http";

export const dynamic = "force-dynamic";

/** GET /api/snapshots/:id/summary -> Summary tab: facts, validated LLM summary, reading order (no model call). */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const parsed = snapshotIdParam.safeParse(await context.params);
  if (!parsed.success) return jsonError("INVALID_REQUEST", 400, requestId);
  try {
    const { db } = deps();
    const summary = await getSummary(db, parsed.data.id);
    if (!summary) return jsonError("NOT_FOUND", 404, requestId);
    return jsonOk(summary, requestId);
  } catch (error) {
    createLogger().error("summary read failed", { requestId, error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}
