import type { HealthResponse } from "@/contracts/snapshots";
import { env } from "@/infrastructure/config";
import { jsonOk, newRequestId } from "../_lib/http";

export const dynamic = "force-dynamic";

/**
 * Liveness probe (Northflank health check). It never touches the database:
 * a probe every few seconds would keep Neon awake and use up its 100 CU-hours
 * a month. Database checks are run by hand (`pnpm live:check`).
 */
export function GET() {
  const body: HealthResponse = { status: "ok", profile: env().APP_PROFILE };
  return jsonOk(body, newRequestId());
}
