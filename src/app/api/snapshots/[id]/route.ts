import { snapshotIdParam, snapshotStatusResponse } from "@/contracts/snapshots";
import { createLogger } from "@/infrastructure/logger";
import { getSnapshotStatus } from "@/modules/indexing";
import { deps, jsonError, jsonOk, newRequestId } from "../../_lib/http";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const parsed = snapshotIdParam.safeParse(await context.params);
  if (!parsed.success) return jsonError("INVALID_REQUEST", 400, requestId);

  try {
    const { db } = deps();
    const status = await getSnapshotStatus(db, parsed.data.id);
    if (!status) return jsonError("NOT_FOUND", 404, requestId);
    return jsonOk(snapshotStatusResponse.parse(status), requestId);
  } catch (error) {
    createLogger().error("snapshot status failed", { requestId, error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}
