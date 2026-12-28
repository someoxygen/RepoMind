import { CloudflareEmbeddingProvider, FakeEmbeddingProvider, type EmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource, GitHubRepositorySource, type RepositorySource } from "@/infrastructure/github";
import { FakeLlmProvider, GeminiProvider, type LlmProvider, type LlmTask } from "@/infrastructure/llm";
import { EMBEDDING_DIMENSIONS } from "@/infrastructure/db";
import { type Env, type Profile, type ProviderChoice, providerChoice } from "./env";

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
  choice: ProviderChoice;
}

export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProfileError";
  }
}

export function chainsFromEnv(env: Env): ModelChains {
  return { answer: env.LLM_CHAIN_ANSWER, analyze: env.LLM_CHAIN_ANALYZE, expand: env.LLM_CHAIN_EXPAND, judge: env.LLM_CHAIN_JUDGE };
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

/**
 * Builds providers per boundary. LLM, embeddings and repository source are
 * chosen independently (e.g. fake LLM + Cloudflare embeddings in Stage 2).
 */
export function resolveProviders(env: Env): Providers {
  const chains = validateModels(env);
  const choice = providerChoice(env);
  return {
    profile: env.APP_PROFILE,
    choice,
    chains,
    llm: buildLlm(env, choice.llm),
    embeddings: buildEmbeddings(env, choice.embedding),
    repositories: choice.repository === "github" ? new GitHubRepositorySource(env.GITHUB_TOKEN) : new FakeRepositorySource(),
  };
}

function buildLlm(env: Env, id: ProviderChoice["llm"]): LlmProvider {
  if (id === "fake") return new FakeLlmProvider();
  if (!env.GEMINI_API_KEY) throw new ProfileError("GEMINI_API_KEY is missing");
  return new GeminiProvider({ apiKey: env.GEMINI_API_KEY });
}

/** Embeddings alone, for the worker and scripts that never call an LLM. */
export function resolveEmbeddings(env: Env): EmbeddingProvider {
  validateModels(env);
  return buildEmbeddings(env, providerChoice(env).embedding);
}

function buildEmbeddings(env: Env, id: ProviderChoice["embedding"]): EmbeddingProvider {
  if (id === "fake") return new FakeEmbeddingProvider(env.EMBEDDING_DIM);
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_API_TOKEN) throw new ProfileError("Cloudflare credentials are missing");
  return new CloudflareEmbeddingProvider({
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: env.CLOUDFLARE_API_TOKEN,
    model: env.EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIM,
  });
}
