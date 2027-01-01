import { describe, expect, it } from "vitest";
import { parseEnv } from "@/infrastructure/config";

/** Stage 6: the live rules for DEPLOY_ENV=production (the Docker image's default, Northflank). */
const production = {
  DEPLOY_ENV: "production",
  DATABASE_URL: "postgres://u:p@ep-quiet-sky-123456-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require",
  APP_PROFILE: "free",
  IP_HASH_SECRET: "x".repeat(32),
  PUBLIC_BASE_URL: "https://repomind.example",
  INDEXING_ENABLED: "false",
  LIVE_ASK_ENABLED: "false",
  REGION_CHECK: "strict",
  TRUSTED_PROXY: "northflank",
};
const message = (source: Record<string, string | undefined>) => {
  try {
    parseEnv(source);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

describe("DEPLOY_ENV=production", () => {
  it("accepts the documented settings without any provider key (live answers off)", () => {
    expect(() => parseEnv(production)).not.toThrow();
  });

  it.each([
    ["INDEXING_ENABLED", "true", /INDEXING_ENABLED=false is required in production/],
    ["REGION_CHECK", "off", /REGION_CHECK=off is not allowed in production/],
    ["REGION_CHECK", "header", /REGION_CHECK=header is not allowed in production/],
    ["TRUSTED_PROXY", "none", /TRUSTED_PROXY=northflank is required/],
    ["IP_HASH_SECRET", "short-secret", /at least 32 characters/],
    ["APP_PROFILE", "fake", /APP_PROFILE=fake/],
    ["LLM_PROVIDER", "fake", /fake providers are not allowed/],
    ["PUBLIC_BASE_URL", "http://repomind.example", /https/],
    ["QUERY_EXPANSION", "tr", /QUERY_EXPANSION=off is required/],
    ["EVIDENCE_GATE_ENABLED", "true", /EVIDENCE_GATE_ENABLED=false is required/],
    ["NEON_DATABASE_URL", "postgres://u:p@ep-x.eu-central-1.aws.neon.tech/db", /NEON_DATABASE_URL is local only/],
    ["DATABASE_URL", "postgres://u:p@ep-quiet-sky-123456.eu-central-1.aws.neon.tech/neondb", /pooled connection string/],
    ["DATABASE_URL", "postgres://repomind:repomind@127.0.0.1:54329/repomind", /local database/],
    ["DATABASE_URL", "postgres://repomind:repomind@host.docker.internal:54329/repomind", /local database/],
  ])("rejects %s=%s", (key, value, error) => {
    expect(message({ ...production, [key]: value })).toMatch(error);
  });

  it("fails closed when a variable is forgotten", () => {
    for (const key of ["IP_HASH_SECRET", "PUBLIC_BASE_URL", "REGION_CHECK", "TRUSTED_PROXY", "INDEXING_ENABLED", "APP_PROFILE"] as const) {
      const rest: Record<string, string | undefined> = { ...production };
      delete rest[key];
      expect(message(rest), key).not.toBe("");
    }
  });

  it("rejects an unknown DEPLOY_ENV everywhere", () => {
    expect(message({ ...production, DEPLOY_ENV: "staging" })).toMatch(/DEPLOY_ENV/);
  });

  it("keeps live answers off, and needs the provider keys again if they are turned on", () => {
    const m = message({ ...production, LIVE_ASK_ENABLED: "true" });
    expect(m).toMatch(/LIVE_ASK_ENABLED=true is not allowed in production yet/);
    expect(m).toMatch(/GEMINI_API_KEY is required when LLM_PROVIDER=gemini and LIVE_ASK_ENABLED=true/);
    expect(m).toMatch(/CLOUDFLARE_ACCOUNT_ID is required/);
  });

  it("never prints secret values", () => {
    const m = message({ ...production, IP_HASH_SECRET: "short-but-secret", DATABASE_URL: "postgres://user:hunter2@127.0.0.1:5432/db" });
    expect(m).not.toContain("short-but-secret");
    expect(m).not.toContain("hunter2");
  });
});

describe("DEPLOY_ENV=test and local development", () => {
  it("allow the fake profile and a local database (the image measured locally)", () => {
    const local = { DATABASE_URL: "postgres://repomind:repomind@host.docker.internal:54329/repomind", APP_PROFILE: "fake", LIVE_ASK_ENABLED: "true", INDEXING_ENABLED: "true" };
    expect(() => parseEnv({ ...local, DEPLOY_ENV: "test" })).not.toThrow();
    expect(() => parseEnv(local)).not.toThrow();
  });
  it("still need provider keys for the free profile outside production", () => {
    expect(message({ DATABASE_URL: "postgres://u:p@localhost:5432/db", APP_PROFILE: "free" })).toMatch(/GEMINI_API_KEY is required when LLM_PROVIDER=gemini/);
  });
});
