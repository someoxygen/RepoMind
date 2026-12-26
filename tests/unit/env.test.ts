import { describe, expect, it } from "vitest";
import { EnvError, parseEnv } from "@/infrastructure/config";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db" };

describe("parseEnv", () => {
  it("defaults to the fake profile with safe flags", () => {
    const env = parseEnv(base);
    expect(env.APP_PROFILE).toBe("fake");
    expect(env.REGION_CHECK).toBe("off");
    expect(env.LIVE_ASK_ENABLED).toBe(false);
    expect(env.EVIDENCE_GATE_ENABLED).toBe(false);
    expect(env.INDEXING_ENABLED).toBe(true);
  });

  it("uses the approved quota defaults (TPM 200,000, not unlimited)", () => {
    const env = parseEnv(base);
    expect(env.QUOTA_GEMINI_4_HYDROGEN_RPM).toBe(4);
    expect(env.QUOTA_GEMINI_4_HYDROGEN_RPD).toBe(18);
    expect(env.QUOTA_GEMINI_3_5_FLASH_LITE_RPD).toBe(400);
    expect(env.QUOTA_GEMINI_3_1_FLASH_LITE_RPD).toBe(400);
    for (const key of ["QUOTA_GEMINI_4_HYDROGEN_TPM", "QUOTA_GEMINI_3_5_FLASH_LITE_TPM", "QUOTA_GEMINI_3_1_FLASH_LITE_TPM"] as const) {
      expect(env[key]).toBe(200_000);
    }
  });

  it("requires DATABASE_URL", () => {
    expect(() => parseEnv({})).toThrow(EnvError);
  });

  it("parses model chains from CSV", () => {
    const env = parseEnv({ ...base, LLM_CHAIN_ANSWER: " gemini-4-hydrogen , gemini-3.5-flash-lite " });
    expect(env.LLM_CHAIN_ANSWER).toEqual(["gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
  });

  it("requires provider keys for the free profile", () => {
    expect(() => parseEnv({ ...base, APP_PROFILE: "free" })).toThrow(/GEMINI_API_KEY/);
  });

  it("rejects the paid profile (documented only)", () => {
    expect(() => parseEnv({ ...base, APP_PROFILE: "paid" })).toThrow(/documented only/);
  });

  it("rejects REGION_CHECK=off and the fake profile in production", () => {
    const prod = { ...base, VERCEL_ENV: "production", IP_HASH_SECRET: "x".repeat(32) };
    expect(() => parseEnv({ ...prod, APP_PROFILE: "fake", REGION_CHECK: "vercel" })).toThrow(/APP_PROFILE=fake/);
    expect(() =>
      parseEnv({ ...prod, APP_PROFILE: "free", REGION_CHECK: "off", GEMINI_API_KEY: "k", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }),
    ).toThrow(/REGION_CHECK=off/);
  });

  it("rejects booleans other than true/false", () => {
    expect(() => parseEnv({ ...base, LIVE_ASK_ENABLED: "yes" })).toThrow(EnvError);
  });

  it("never includes secret values in the error message", () => {
    const secret = "super-secret-value-123";
    try {
      parseEnv({ ...base, IP_HASH_SECRET: secret });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect((error as Error).message).toContain("IP_HASH_SECRET");
      expect((error as Error).message).not.toContain(secret);
    }
  });
});
