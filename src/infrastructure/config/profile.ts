import { FakeEmbeddingProvider, type EmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource, type RepositorySource } from "@/infrastructure/github";
import { FakeLlmProvider, type LlmProvider, type LlmTask } from "@/infrastructure/llm";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db/schema";
import type { Env, Profile } from "./env";

/**
 * The only place that knows about profiles. Modules receive providers and
 * task chains; they never see a model choice or a profile name.
 */

/** Models the free profile may ever call. Groq and gemini-3.8-flash are intentionally absent. */
export const FREE_LLM_MODELS = ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"] as const;
export const FREE_EMBEDDING_MODELS = ["@cf/baai/bge-m3"] as const;

export type ModelChains = Record<LlmTask, readonly string[]>;

export interface Providers {
  profile: Profile;
  llm: LlmProvider;
  embeddings: EmbeddingProvider;
  repositories: RepositorySource;
  chains: ModelChains;
}

export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProfileError";
  }
}

export function chainsFromEnv(env: Env): ModelChains {
  return { answer: env.LLM_CHAIN_ANSWER, analyze: env.LLM_CHAIN_ANALYZE, expand: env.LLM_CHAIN_EXPAND };
}

/**
 * Validates model chains against the allowlist. The fake profile simulates the
 * free profile, so it uses the same allowlist (a typo fails in dev, not live).
 */
export function validateModels(env: Env): ModelChains {
  if (env.APP_PROFILE === "paid") {
    throw new ProfileError("APP_PROFILE=paid is documented only and not implemented");
  }
  const chains = chainsFromEnv(env);
  const allowed = new Set<string>(FREE_LLM_MODELS);
  for (const [task, chain] of Object.entries(chains)) {
    if (chain.length === 0) throw new ProfileError(`Model chain for task "${task}" is empty`);
    for (const model of chain) {
      if (!allowed.has(model)) {
        throw new ProfileError(`Model "${model}" in chain "${task}" is not allowed in the ${env.APP_PROFILE} profile`);
      }
    }
  }
  if (!(FREE_EMBEDDING_MODELS as readonly string[]).includes(env.EMBEDDING_MODEL)) {
    throw new ProfileError(`Embedding model "${env.EMBEDDING_MODEL}" is not allowed in the ${env.APP_PROFILE} profile`);
  }
  if (env.EMBEDDING_DIM !== EMBEDDING_DIMENSIONS) {
    throw new ProfileError(`EMBEDDING_DIM=${env.EMBEDDING_DIM} does not match the schema (vector(${EMBEDDING_DIMENSIONS}))`);
  }
  return chains;
}

export function resolveProviders(env: Env): Providers {
  const chains = validateModels(env);
  switch (env.APP_PROFILE) {
    case "fake":
      return {
        profile: "fake",
        llm: new FakeLlmProvider(),
        embeddings: new FakeEmbeddingProvider(env.EMBEDDING_DIM),
        repositories: new FakeRepositorySource(),
        chains,
      };
    case "free":
      // Real Gemini / Cloudflare / GitHub providers arrive in Stages 2–3.
      throw new ProfileError("APP_PROFILE=free providers are not implemented yet (Stages 2–3)");
    case "paid":
      throw new ProfileError("APP_PROFILE=paid is documented only and not implemented");
  }
}
