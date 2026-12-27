import { type Env, FREE_LLM_MODELS, chainsFromEnv } from "@/infrastructure/config";
import type { Database } from "@/infrastructure/db";
import { type LlmProvider, ModelRouter } from "@/infrastructure/llm";
import { llmQuotaPort } from "@/modules/usage";

/** The one place that turns env values into a ModelRouter (web route, worker, scripts). */
export function buildRouter(config: Env, db: Database, provider: LlmProvider, over: { recordUsage?: boolean } = {}): ModelRouter {
  const chains = chainsFromEnv(config);
  const H = "gemini-4-hydrogen";
  const F5 = "gemini-3.5-flash-lite";
  const F1 = "gemini-3.1-flash-lite";
  return new ModelRouter({
    provider,
    db,
    quota: llmQuotaPort(db),
    chains: { answer: [...chains.answer], analyze: [...chains.analyze], expand: [...chains.expand] },
    allowedModels: FREE_LLM_MODELS,
    limits: {
      [H]: { rpm: config.QUOTA_GEMINI_4_HYDROGEN_RPM, rpd: config.QUOTA_GEMINI_4_HYDROGEN_RPD, tpm: config.QUOTA_GEMINI_4_HYDROGEN_TPM },
      [F5]: { rpm: config.QUOTA_GEMINI_3_5_FLASH_LITE_RPM, rpd: config.QUOTA_GEMINI_3_5_FLASH_LITE_RPD, tpm: config.QUOTA_GEMINI_3_5_FLASH_LITE_TPM },
      [F1]: { rpm: config.QUOTA_GEMINI_3_1_FLASH_LITE_RPM, rpd: config.QUOTA_GEMINI_3_1_FLASH_LITE_RPD, tpm: config.QUOTA_GEMINI_3_1_FLASH_LITE_TPM },
    },
    // Stage 3B review: Hydrogen's whole day goes to repo analysis; the answer chain does not contain it.
    taskShares: { analyze: { [H]: config.QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE } },
    firstTextTimeoutMs: config.LLM_FIRST_TEXT_TIMEOUT_MS,
    streamTimeoutMs: config.LLM_STREAM_TIMEOUT_MS,
    taskOverrides: {
      analyze: { firstTextTimeoutMs: config.LLM_FIRST_TEXT_TIMEOUT_ANALYZE_MS, streamTimeoutMs: config.LLM_STREAM_TIMEOUT_ANALYZE_MS, maxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS_ANALYZE },
    },
    thinking: { answer: config.LLM_THINKING_ANSWER, analyze: config.LLM_THINKING_ANALYZE },
    defaultMaxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS,
    maxOutputTokensByModel: config.LLM_MAX_OUTPUT_TOKENS_BY_MODEL,
    recordUsage: over.recordUsage,
  });
}
