/**
 * Node.js part of instrumentation.ts (imported only in the nodejs runtime, so
 * the Edge build never sees process.exit).
 *
 * Invalid config stops the server. Next.js logs an error thrown from register()
 * and keeps serving, so a production server (next start, the Docker image)
 * exits on its own: it must never run with settings that failed the checks in
 * src/infrastructure/config/env.ts.
 */
export async function registerNode() {
  const { env, validateModels, EnvError, ProfileError } = await import("@/infrastructure/config");
  let config;
  try {
    config = env();
    validateModels(config);
  } catch (error) {
    if (process.env.NODE_ENV === "production") {
      // Keys and messages only: EnvError and ProfileError never contain values.
      const issues = error instanceof EnvError ? error.issues : error instanceof ProfileError ? [error.message] : [error instanceof Error ? error.name : "unknown"];
      const { createLogger } = await import("@/infrastructure/logger");
      createLogger("error").error("invalid configuration; not starting", { issues: issues.join(" | ") });
      process.exit(1);
    }
    throw error;
  }
  // Live image (Stage 6): load the demo snapshots' main data once, in the background.
  // The server starts even when the database does not answer; the next request loads what is missing.
  if (config.DEPLOY_ENV) {
    const [{ deps }, { warmDemoSnapshots }, { createLogger }] = await Promise.all([
      import("@/app/api/_lib/http"),
      import("@/modules/reads"),
      import("@/infrastructure/logger"),
    ]);
    const log = createLogger(config.LOG_LEVEL, { task: "cache warm-up" });
    const { db, reads } = deps();
    const started = Date.now();
    void warmDemoSnapshots(db, reads).then(
      ({ snapshots }) => log.info("demo data cached", { snapshots, ms: Date.now() - started }),
      (error: unknown) => log.warn("demo data not cached; pages load it on first use", { error: error instanceof Error ? error.name : "unknown" }),
    );
  }
}
