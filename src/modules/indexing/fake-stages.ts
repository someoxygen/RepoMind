import { setTimeout as sleep } from "node:timers/promises";
import type { StageRunners } from "./pipeline";

/**
 * Stage 1 placeholder pipeline: walks through every real stage with timed
 * progress steps but does no real work. Snapshots it produces are marked
 * `stats.fake = true` and the UI labels them as fake.
 */
export function fakeStageRunners(stageMs: number, steps = 4): StageRunners {
  const run: StageRunners["downloading"] = async ({ progress, signal }) => {
    for (let i = 1; i <= steps; i++) {
      await sleep(stageMs / steps, undefined, { signal });
      await progress((i / steps) * 100);
    }
  };
  return { downloading: run, parsing: run, embedding: run, analyzing: run };
}
