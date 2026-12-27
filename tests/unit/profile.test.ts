import { describe, expect, it } from "vitest";
import { FREE_LLM_MODELS, ProfileError, parseEnv, resolveProviders, validateModels } from "@/infrastructure/config";

const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db" };

describe("profiles", () => {
  it("has exactly three profiles", async () => {
    const { PROFILES } = await import("@/infrastructure/config");
    expect([...PROFILES]).toEqual(["fake", "free", "paid"]);
  });

  it("resolves fake providers without keys or network", () => {
    const providers = resolveProviders(parseEnv(base));
    expect(providers.profile).toBe("fake");
    expect(providers.llm.id).toBe("fake");
    expect(providers.embeddings.dimensions).toBe(1024);
    // Stage 3B review: live answers are Flash-Lite only. After Stage 4: analysis too (Hydrogen opt-in via env).
    expect(providers.chains.answer).toEqual(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
    expect(providers.chains.analyze).toEqual(["gemini-3.5-flash-lite"]);
  });

  it("the free allowlist contains only the approved Gemini models", () => {
    expect([...FREE_LLM_MODELS]).toEqual(["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
  });

  it.each([
    ["gemini-3.8-flash"],
    ["llama-3.3-70b-versatile"], // Groq-hosted model id
    ["claude-opus-5-6"], // paid model must never appear in a free chain
  ])("refuses to start with %s in a chain", (model) => {
    const env = parseEnv({ ...base, LLM_CHAIN_ANSWER: `gemini-4-hydrogen,${model}` });
    expect(() => validateModels(env)).toThrow(ProfileError);
  });

  it("refuses an empty chain", () => {
    expect(() => validateModels(parseEnv({ ...base, LLM_CHAIN_EXPAND: " , " }))).toThrow(/empty/);
  });

  it("refuses an embedding dimension that does not match the schema", () => {
    expect(() => validateModels(parseEnv({ ...base, EMBEDDING_DIM: "768" }))).toThrow(/EMBEDDING_DIM/);
  });

  it("refuses a non-allowlisted embedding model", () => {
    expect(() => validateModels(parseEnv({ ...base, EMBEDDING_MODEL: "voyage-code-4" }))).toThrow(ProfileError);
  });

  it("builds the real providers for the free profile, never the fakes", () => {
    const env = parseEnv({ ...base, APP_PROFILE: "free", GEMINI_API_KEY: "k", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", CLOUDFLARE_API_TOKEN: "t" });
    const p = resolveProviders(env);
    expect(p.llm.id).toBe("gemini");
    expect(p.embeddings.id).toBe("cloudflare");
  });
});
