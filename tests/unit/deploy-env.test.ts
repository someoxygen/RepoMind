import { describe, expect, it } from "vitest";
import { parseEnv } from "@/infrastructure/config";

/** Stage 6: the live rules for Vercel production and preview deployments (docs/deploy.md). */
const live = {
  DATABASE_URL: "postgres://u:p@db.example:5432/neondb",
  APP_PROFILE: "free",
  GEMINI_API_KEY: "k",
  CLOUDFLARE_ACCOUNT_ID: "a",
  CLOUDFLARE_API_TOKEN: "t",
  IP_HASH_SECRET: "x".repeat(32),
  INDEXING_ENABLED: "false",
  LIVE_ASK_ENABLED: "false",
  REGION_CHECK: "vercel",
  TRUSTED_PROXY: "vercel",
};
const production = { ...live, VERCEL_ENV: "production", PUBLIC_BASE_URL: "https://repomind.example" };
const preview = { ...live, VERCEL_ENV: "preview" };

describe("live environment rules", () => {
  it("accepts the documented production and preview settings", () => {
    expect(() => parseEnv(production)).not.toThrow();
    expect(() => parseEnv(preview)).not.toThrow();
  });

  it.each([
    ["INDEXING_ENABLED", "true", /INDEXING_ENABLED=false is required/],
    ["REGION_CHECK", "off", /REGION_CHECK=off is not allowed/],
    ["TRUSTED_PROXY", "none", /TRUSTED_PROXY/],
    ["IP_HASH_SECRET", "", /IP_HASH_SECRET/],
    ["IP_HASH_SECRET", "short-secret", /at least 32 characters/],
    ["APP_PROFILE", "fake", /APP_PROFILE=fake/],
  ])("rejects %s=%s in production and in a preview", (key, value, error) => {
    expect(() => parseEnv({ ...production, [key]: value })).toThrow(error);
    expect(() => parseEnv({ ...preview, [key]: value })).toThrow(error);
  });

  it("names the environment in the message", () => {
    expect(() => parseEnv({ ...preview, INDEXING_ENABLED: "true" })).toThrow(/in a Vercel preview/);
    expect(() => parseEnv({ ...production, INDEXING_ENABLED: "true" })).toThrow(/in production/);
  });

  it("keeps live answers off in a preview; production may turn them on later", () => {
    expect(() => parseEnv({ ...preview, LIVE_ASK_ENABLED: "true" })).toThrow(/LIVE_ASK_ENABLED=false is required in a Vercel preview/);
    expect(() => parseEnv({ ...production, LIVE_ASK_ENABLED: "true" })).not.toThrow();
  });

  it("requires an https PUBLIC_BASE_URL in production only", () => {
    const { PUBLIC_BASE_URL: _unset, ...noUrl } = production;
    expect(() => parseEnv(noUrl)).toThrow(/PUBLIC_BASE_URL is required in production/);
    expect(() => parseEnv({ ...production, PUBLIC_BASE_URL: "" })).toThrow(/PUBLIC_BASE_URL: is empty .* required in production/);
    expect(() => parseEnv({ ...production, PUBLIC_BASE_URL: "http://repomind.example" })).toThrow(/https/);
    expect(() => parseEnv({ ...preview, PUBLIC_BASE_URL: "" })).not.toThrow();
  });

  it("leaves local development alone", () => {
    expect(() => parseEnv({ DATABASE_URL: live.DATABASE_URL, INDEXING_ENABLED: "true", LIVE_ASK_ENABLED: "true" })).not.toThrow();
  });
});
