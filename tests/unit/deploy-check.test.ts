import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deployProblems } from "../../scripts/lib/deploy-check";

const live = {
  DATABASE_URL: "postgres://u:p@ep-quiet-sky-123456-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require",
  APP_PROFILE: "free",
  GEMINI_API_KEY: "k",
  CLOUDFLARE_ACCOUNT_ID: "a",
  CLOUDFLARE_API_TOKEN: "t",
  IP_HASH_SECRET: "x".repeat(32),
  INDEXING_ENABLED: "false",
  LIVE_ASK_ENABLED: "false",
  REGION_CHECK: "vercel",
  TRUSTED_PROXY: "vercel",
  PUBLIC_BASE_URL: "https://repomind.example",
};

describe("deploy:check (Vercel build)", () => {
  it("passes the documented production and preview settings", () => {
    expect(deployProblems({ ...live, VERCEL_ENV: "production" })).toEqual({ deployed: true, problems: [] });
    expect(deployProblems({ ...live, VERCEL_ENV: "preview" })).toEqual({ deployed: true, problems: [] });
  });

  it("does nothing outside a Vercel production or preview build", () => {
    expect(deployProblems({ DATABASE_URL: "postgres://repomind:repomind@127.0.0.1:54329/repomind" })).toEqual({ deployed: false, problems: [] });
  });

  it("reports env errors by key, never by value", () => {
    const { problems } = deployProblems({ ...live, VERCEL_ENV: "preview", LIVE_ASK_ENABLED: "true", IP_HASH_SECRET: "short-but-secret" });
    expect(problems.join("\n")).toMatch(/LIVE_ASK_ENABLED/);
    expect(problems.join("\n")).toMatch(/IP_HASH_SECRET/);
    expect(problems.join("\n")).not.toContain("short-but-secret");
  });

  it("needs Neon's pooled host, no local database and no NEON_DATABASE_URL", () => {
    const direct = live.DATABASE_URL.replace("-pooler", "");
    expect(deployProblems({ ...live, VERCEL_ENV: "production", DATABASE_URL: direct }).problems).toEqual([expect.stringMatching(/pooled/)]);
    expect(deployProblems({ ...live, VERCEL_ENV: "production", DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db" }).problems).toEqual([expect.stringMatching(/local database/)]);
    expect(deployProblems({ ...live, VERCEL_ENV: "production", NEON_DATABASE_URL: direct }).problems).toEqual([expect.stringMatching(/NEON_DATABASE_URL/)]);
  });

  it("keeps query expansion and the evidence gate off", () => {
    const { problems } = deployProblems({ ...live, VERCEL_ENV: "production", QUERY_EXPANSION: "tr", EVIDENCE_GATE_ENABLED: "true" });
    expect(problems).toEqual([expect.stringMatching(/QUERY_EXPANSION/), expect.stringMatching(/EVIDENCE_GATE_ENABLED/)]);
  });
});

describe("vercel.json", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { regions: string[]; git: { deploymentEnabled: unknown }; buildCommand: string };
  it("pins functions to Frankfurt and turns off Git deployments", () => {
    expect(config.regions).toEqual(["fra1"]);
    expect(config.git.deploymentEnabled).toBe(false);
  });
  it("runs deploy:check before the build", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    expect(config.buildCommand).toBe("pnpm vercel-build");
    expect(pkg.scripts["vercel-build"]).toMatch(/^pnpm deploy:check && next build$/);
  });
});
