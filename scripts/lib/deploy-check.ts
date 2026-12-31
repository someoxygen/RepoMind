import { EnvError, ProfileError, parseEnv, validateModels } from "@/infrastructure/config";

/**
 * Build-time check for Vercel (`pnpm vercel-build` runs it before `next build`):
 * a production or preview build with a wrong setting fails before anything is
 * deployed. Messages name keys only, never values.
 */
export function deployProblems(source: Record<string, string | undefined>): { deployed: boolean; problems: string[] } {
  const deployed = source.VERCEL_ENV === "production" || source.VERCEL_ENV === "preview";
  if (!deployed) return { deployed, problems: [] };
  let config;
  try {
    config = parseEnv(source);
    validateModels(config);
  } catch (error) {
    if (error instanceof EnvError) return { deployed, problems: error.issues };
    if (error instanceof ProfileError) return { deployed, problems: [error.message] };
    throw error;
  }
  const problems: string[] = [];
  const host = new URL(config.DATABASE_URL).hostname.toLowerCase();
  if (host === "localhost" || host.startsWith("127.") || host === "::1" || host === "[::1]") {
    problems.push("DATABASE_URL: points to a local database");
  } else if (host.endsWith(".neon.tech") && !host.split(".")[0]!.endsWith("-pooler")) {
    problems.push("DATABASE_URL: use Neon's pooled connection string (host ending in -pooler) on Vercel");
  }
  if (source.NEON_DATABASE_URL?.trim()) problems.push("NEON_DATABASE_URL: local only (demo:publish); do not set it on Vercel");
  // Stage 5 decisions that hold on the live site.
  if (config.QUERY_EXPANSION !== "off") problems.push("QUERY_EXPANSION: must be off");
  if (config.EVIDENCE_GATE_ENABLED) problems.push("EVIDENCE_GATE_ENABLED: must be false");
  return { deployed, problems };
}
