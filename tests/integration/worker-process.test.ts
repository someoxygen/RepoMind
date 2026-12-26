import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeEach, expect, it } from "vitest";
import { enqueueSnapshot, getSnapshotStatus } from "@/modules/indexing";
import { openTestDb, resetDb, sampleInput } from "./helpers";
import { TEST_DATABASE_URL } from "./test-db";

const handle = openTestDb();
beforeEach(() => resetDb(handle));
afterAll(() => handle.close());

it("the worker runs as its own process and completes a fake job", async () => {
  const { snapshotId } = await enqueueSnapshot(handle.db, sampleInput());

  const child = spawn(process.execPath, ["--import", "tsx", "src/worker/main.ts"], {
    env: { ...process.env, APP_PROFILE: "fake", DATABASE_URL: TEST_DATABASE_URL, FAKE_STAGE_MS: "40", WORKER_POLL_MS: "100", LOG_LEVEL: "warn" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));

  try {
    let status = "";
    for (let i = 0; i < 150 && status !== "ready"; i++) {
      await sleep(100);
      status = (await getSnapshotStatus(handle.db, snapshotId))?.status ?? "";
    }
    expect(stderr).toBe("");
    expect(status).toBe("ready");
  } finally {
    child.kill("SIGTERM");
  }
}, 30_000);
