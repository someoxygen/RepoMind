import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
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
    // Stage 3B: AI Studio shows 5 RPM / 20 RPD for Hydrogen and 15 RPM / 500 RPD for 3.5 Flash-Lite; the app keeps a margin.
    expect(env.QUOTA_GEMINI_4_HYDROGEN_RPD).toBe(16);
    // Stage 3B review: Hydrogen is not in the live answer chain; its whole day is for analysis.
    expect(env.QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE).toBe(16);
    expect(env.LLM_CHAIN_ANSWER).toEqual(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    expect("QUOTA_IP_HYDROGEN_PER_DAY" in env).toBe(false);
    expect("QUOTA_GEMINI_3_1_FLASH_LITE_SHARE_EXPAND" in env).toBe(false);
    expect(env.ASK_DEADLINE_MS).toBe(55_000);
    expect(env.QUERY_EXPANSION).toBe("off");
    expect(env.QUOTA_GEMINI_3_5_FLASH_LITE_RPM).toBe(12);
    expect(env.QUOTA_GEMINI_3_5_FLASH_LITE_RPD).toBe(400);
    expect(env.QUOTA_GEMINI_3_1_FLASH_LITE_RPM).toBe(8);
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
  describe("empty or comment-only values", () => {
    const cf = { ...base, EMBEDDING_PROVIDER: "cloudflare", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) };
    const message = (source: Record<string, string | undefined>) => {
      try {
        parseEnv(source);
      } catch (error) {
        expect(error).toBeInstanceOf(EnvError);
        return (error as Error).message;
      }
      throw new Error("expected EnvError");
    };

    it("explains a required key whose line has no value", () => {
      const m = message({ ...cf, CLOUDFLARE_API_TOKEN: "   " });
      expect(m).toContain("CLOUDFLARE_API_TOKEN: is empty (its line has no value after '=') but it is required when EMBEDDING_PROVIDER=cloudflare");
      expect(m).toContain("keep comments on their own line");
    });

    it("explains a required key whose value is only a comment (loaders that keep inline comments)", () => {
      const m = message({ ...cf, CLOUDFLARE_API_TOKEN: "# Workers AI permission only" });
      expect(m).toContain("CLOUDFLARE_API_TOKEN: is empty (its line has only a comment after '=') but it is required when EMBEDDING_PROVIDER=cloudflare");
      expect(m).not.toContain("Workers AI permission only");
    });

    it("explains an empty DATABASE_URL instead of a URL type error", () => {
      expect(message({ DATABASE_URL: "" })).toContain("DATABASE_URL: is empty (its line has no value after '=') but it is required.");
      expect(message({ DATABASE_URL: "# local postgres" })).toContain("DATABASE_URL: is empty (its line has only a comment after '=')");
    });

    it("treats a comment-only optional key as unset", () => {
      const env = parseEnv({ ...base, GITHUB_TOKEN: "# fine-grained PAT", CLOUDFLARE_API_TOKEN: "  # Workers AI only" });
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.CLOUDFLARE_API_TOKEN).toBeUndefined();
    });

    it("flags a secret that carries an inline comment, without printing it", () => {
      const m = message({ ...cf, CLOUDFLARE_API_TOKEN: "tok-123456 # Workers AI permission only" });
      expect(m).toContain("CLOUDFLARE_API_TOKEN: contains whitespace");
      expect(m).not.toContain("tok-123456");
    });
  });
});

describe(".env.example", () => {
  const lines = readFileSync(".env.example", "utf8").split("\n");
  it("keeps comments on their own lines (no value is followed by a comment)", () => {
    const inline = lines.filter((l) => /^[A-Z0-9_]+=/.test(l) && l.includes("#"));
    expect(inline).toEqual([]);
  });
  it("parses as a valid configuration as-is", () => {
    const source = Object.fromEntries(lines.filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    expect(parseEnv(source).APP_PROFILE).toBe("fake");
  });
});
