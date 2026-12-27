import { snapshotIdParam } from "@/contracts/snapshots";
import { createLogger } from "@/infrastructure/logger";
import { getSavedAnswers } from "@/modules/answer";
import { deps, jsonError, jsonOk, newRequestId } from "../../../_lib/http";

export const dynamic = "force-dynamic";

/** GET /api/snapshots/:id/questions -> saved answers (no model call, no region check needed). */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const parsed = snapshotIdParam.safeParse(await context.params);
  if (!parsed.success) return jsonError("INVALID_REQUEST", 400, requestId);
  try {
    const { db } = deps();
    return jsonOk(await getSavedAnswers(db, parsed.data.id), requestId);
  } catch (error) {
    createLogger().error("saved answers failed", { requestId, error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}
