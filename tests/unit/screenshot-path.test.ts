import { describe, expect, it } from "vitest";
import { screenshotPath, shouldUpdate } from "../e2e/screenshot-path";

describe("E2E screenshot path (approved records only on request)", () => {
  it("a plain run never writes to docs/screenshots", () => {
    for (const stage of ["stage-1", "stage-2", "stage-3b", "stage-4"] as const) expect(screenshotPath(stage, "desktop/a.png", {} as NodeJS.ProcessEnv)).toBe(`test-results/screenshots/${stage}/desktop/a.png`);
  });
  it("UPDATE_SCREENSHOTS names the stages to rewrite", () => {
    const env = { UPDATE_SCREENSHOTS: "stage-3b" } as unknown as NodeJS.ProcessEnv;
    expect(screenshotPath("stage-3b", "x.png", env)).toBe("docs/screenshots/stage-3b/x.png");
    expect(screenshotPath("stage-2", "x.png", env)).toBe("test-results/screenshots/stage-2/x.png");
    expect(shouldUpdate("stage-1", { UPDATE_SCREENSHOTS: "all" } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(shouldUpdate("stage-1", { UPDATE_STAGE1_SCREENSHOTS: "1" } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(shouldUpdate("stage-2", { UPDATE_SCREENSHOTS: "" } as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});
