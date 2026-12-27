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
    taskShares: {
      answer: { [H]: config.QUOTA_GEMINI_4_HYDROGEN_SHARE_ANSWER },
      analyze: { [H]: config.QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE },
      expand: { [F1]: config.QUOTA_GEMINI_3_1_FLASH_LITE_SHARE_EXPAND },
    },
    ipModelLimits: { [H]: config.QUOTA_IP_HYDROGEN_PER_DAY },
    firstTextTimeoutMs: config.LLM_FIRST_TEXT_TIMEOUT_MS,
    streamTimeoutMs: config.LLM_STREAM_TIMEOUT_MS,
    thinking: { answer: config.LLM_THINKING_ANSWER },
    defaultMaxOutputTokens: config.LLM_MAX_OUTPUT_TOKENS,
    maxOutputTokensByModel: config.LLM_MAX_OUTPUT_TOKENS_BY_MODEL,
    recordUsage: over.recordUsage,
  });
}
