import { snapshotIdParam } from "@/contracts/snapshots";
import { createLogger } from "@/infrastructure/logger";
import { deps, jsonError, jsonOk, newRequestId } from "../../../_lib/http";

export const dynamic = "force-dynamic";

/** GET /api/snapshots/:id/architecture -> modules with files, module edges (runtime / type-only), cycles. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const parsed = snapshotIdParam.safeParse(await context.params);
  if (!parsed.success) return jsonError("INVALID_REQUEST", 400, requestId);
  try {
    return jsonOk(await deps().reads.architecture(parsed.data.id), requestId);
  } catch (error) {
    createLogger().error("architecture read failed", { requestId, error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}
