import { sql } from "drizzle-orm";
import type { HealthResponse } from "@/contracts/snapshots";
import { deps, jsonOk, newRequestId } from "../_lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = newRequestId();
  const { config, db } = deps();
  let dbStatus: HealthResponse["db"] = "ok";
  try {
    await db.execute(sql`select 1`);
  } catch {
    dbStatus = "error";
  }
  const body: HealthResponse = { status: dbStatus === "ok" ? "ok" : "degraded", db: dbStatus, profile: config.APP_PROFILE };
  return jsonOk(body, requestId, { status: dbStatus === "ok" ? 200 : 503 });
}
