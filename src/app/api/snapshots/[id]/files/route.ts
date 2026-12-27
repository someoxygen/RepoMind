import type { NextRequest } from "next/server";
import { snapshotIdParam } from "@/contracts/snapshots";
import { createLogger } from "@/infrastructure/logger";
import { getSnapshotFile } from "@/modules/answer";
import { deps, jsonError, jsonOk, newRequestId } from "../../../_lib/http";

export const dynamic = "force-dynamic";

/** GET /api/snapshots/:id/files?path=lib/core/Axios.js -> indexed file content for the code panel. */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const parsed = snapshotIdParam.safeParse(await context.params);
  const path = request.nextUrl.searchParams.get("path");
  if (!parsed.success || !path || path.length > 1024) return jsonError("INVALID_REQUEST", 400, requestId);
  try {
    const { db } = deps();
    const file = await getSnapshotFile(db, parsed.data.id, path);
    if (!file) return jsonError("NOT_FOUND", 404, requestId);
    // A snapshot never changes, so the browser may keep it.
    return jsonOk(file, requestId, { cacheControl: "private, max-age=3600" });
  } catch (error) {
    createLogger().error("file read failed", { requestId, error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}
