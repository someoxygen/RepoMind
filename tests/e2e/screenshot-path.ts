/**
 * Where an E2E screenshot goes (Stage 3B review).
 *
 * The approved records in docs/screenshots/<stage> are written only on
 * request: `pnpm test:e2e:screenshots <stage,...>` sets
 * UPDATE_SCREENSHOTS to a comma-separated stage list (or "all"). Every other
 * run writes to test-results/screenshots/<stage>, which is git-ignored, so a
 * plain `pnpm test:e2e` never changes an approved screenshot.
 *
 * UPDATE_STAGE1_SCREENSHOTS=1 is still accepted for stage-1.
 */
export type ScreenshotStage = "stage-1" | "stage-2" | "stage-3b" | "stage-4";

export function shouldUpdate(stage: ScreenshotStage, env: NodeJS.ProcessEnv = process.env): boolean {
  if (stage === "stage-1" && env.UPDATE_STAGE1_SCREENSHOTS) return true;
  const list = (env.UPDATE_SCREENSHOTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes("all") || list.includes(stage);
}

export function screenshotPath(stage: ScreenshotStage, file: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${shouldUpdate(stage, env) ? "docs/screenshots" : "test-results/screenshots"}/${stage}/${file}`;
}
