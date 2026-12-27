import type { NextRequest } from "next/server";
import { snapshotIdParam } from "@/contracts/snapshots";
import { createLogger } from "@/infrastructure/logger";
import { getEdgeImports } from "@/modules/architecture";
import { deps, jsonError, jsonOk, newRequestId } from "../../../../_lib/http";

export const dynamic = "force-dynamic";

const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;

/** GET /api/snapshots/:id/architecture/edge?from=a&to=b -> the import lines behind one module edge. */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const requestId = newRequestId();
  const parsed = snapshotIdParam.safeParse(await context.params);
  const from = request.nextUrl.searchParams.get("from") ?? "";
  const to = request.nextUrl.searchParams.get("to") ?? "";
  if (!parsed.success || !SLUG.test(from) || !SLUG.test(to)) return jsonError("INVALID_REQUEST", 400, requestId);
  try {
    const { db } = deps();
    const edge = await getEdgeImports(db, parsed.data.id, from, to);
    if (!edge) return jsonError("NOT_FOUND", 404, requestId);
    return jsonOk(edge, requestId);
  } catch (error) {
    createLogger().error("edge read failed", { requestId, error: error instanceof Error ? error.name : "unknown" });
    return jsonError("INTERNAL", 500, requestId);
  }
}
