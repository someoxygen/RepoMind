import { z } from "zod";

/**
 * Environment validation. Runs once at startup (web and worker).
 * Invalid configuration is a hard failure: the process must not start.
 */

const bool = (defaultValue: boolean) =>
  z
    .enum(["true", "false"])
    .default(defaultValue ? "true" : "false")
    .transform((v) => v === "true");

const int = (defaultValue: number) =>
  z.coerce.number().int().nonnegative().default(defaultValue);

const csv = (defaultValue: string) =>
  z
    .string()
    .default(defaultValue)
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );

const optionalSecret = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v : undefined));

export const PROFILES = ["fake", "free", "paid"] as const;
export type Profile = (typeof PROFILES)[number];

const baseSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),

  APP_PROFILE: z.enum(PROFILES).default("fake"),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  INDEXING_ENABLED: bool(true),
  REGION_CHECK: z.enum(["vercel", "off"]).default("off"),
  LIVE_ASK_ENABLED: bool(false),
  EVIDENCE_GATE_ENABLED: bool(false),
  TRUSTED_PROXY: z.enum(["vercel", "none"]).default("none"),
  IP_HASH_SECRET: optionalSecret,
  PUBLIC_BASE_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== "" ? v : undefined))
    .pipe(z.url().optional()),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

  // Free profile providers
  GEMINI_API_KEY: optionalSecret,
  CLOUDFLARE_ACCOUNT_ID: optionalSecret,
  CLOUDFLARE_API_TOKEN: optionalSecret,
  LLM_CHAIN_ANSWER: csv("gemini-4-hydrogen,gemini-3.5-flash-lite,gemini-3.1-flash-lite"),
  LLM_CHAIN_ANALYZE: csv("gemini-4-hydrogen,gemini-3.5-flash-lite"),
  LLM_CHAIN_EXPAND: csv("gemini-3.1-flash-lite"),
  EMBEDDING_MODEL: z.string().default("@cf/baai/bge-m3"),
  EMBEDDING_DIM: int(1024).pipe(z.number().positive()),
  LLM_CONTEXT_TOKENS: int(10_000),
  LLM_MAX_OUTPUT_TOKENS: int(1_500),

  // Quotas (update from the AI Studio panel)
  QUOTA_GEMINI_4_HYDROGEN_RPM: int(4),
  QUOTA_GEMINI_4_HYDROGEN_RPD: int(18),
  QUOTA_GEMINI_4_HYDROGEN_TPM: int(200_000),
  QUOTA_GEMINI_4_HYDROGEN_SHARE_ANSWER: int(14),
  QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE: int(4),
  QUOTA_GEMINI_3_5_FLASH_LITE_RPM: int(8),
  QUOTA_GEMINI_3_5_FLASH_LITE_RPD: int(400),
  QUOTA_GEMINI_3_5_FLASH_LITE_TPM: int(200_000),
  QUOTA_GEMINI_3_1_FLASH_LITE_RPM: int(8),
  QUOTA_GEMINI_3_1_FLASH_LITE_RPD: int(400),
  QUOTA_GEMINI_3_1_FLASH_LITE_TPM: int(200_000),
  QUOTA_GEMINI_3_1_FLASH_LITE_SHARE_EXPAND: int(250),
  QUOTA_CF_NEURONS_PER_DAY: int(9_000),
  QUOTA_IP_ASK_PER_DAY: int(10),
  QUOTA_IP_HYDROGEN_PER_DAY: int(3),
  QUOTA_IP_REPO_SUBMIT_PER_MIN: int(5),
  QUOTA_IP_REPO_SUBMIT_PER_DAY: int(20),
  QUOTA_IP_INDEX_PER_DAY: int(3),

  // Local indexing
  GITHUB_TOKEN: optionalSecret,
  NEON_DATABASE_URL: optionalSecret,

  // Paid profile (documented only)
  ANTHROPIC_API_KEY: optionalSecret,
  VOYAGE_API_KEY: optionalSecret,

  // Worker
  WORKER_POLL_MS: int(1_000),
  FAKE_STAGE_MS: int(800),
});

export type Env = z.infer<typeof baseSchema>;

export const envSchema = baseSchema.superRefine((env, ctx) => {
  const production = env.VERCEL_ENV === "production";

  if (production && env.REGION_CHECK === "off") {
    ctx.addIssue({
      code: "custom",
      path: ["REGION_CHECK"],
      message: "REGION_CHECK=off is not allowed in production",
    });
  }
  if (production && env.APP_PROFILE === "fake") {
    ctx.addIssue({
      code: "custom",
      path: ["APP_PROFILE"],
      message: "APP_PROFILE=fake is not allowed in production",
    });
  }
  if (production && !env.IP_HASH_SECRET) {
    ctx.addIssue({
      code: "custom",
      path: ["IP_HASH_SECRET"],
      message: "IP_HASH_SECRET is required in production",
    });
  }
  if (env.IP_HASH_SECRET && env.IP_HASH_SECRET.length < 32) {
    ctx.addIssue({
      code: "custom",
      path: ["IP_HASH_SECRET"],
      message: "IP_HASH_SECRET must be at least 32 characters",
    });
  }

  if (env.APP_PROFILE === "free") {
    for (const key of ["GEMINI_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"] as const) {
      if (!env[key]) {
        ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when APP_PROFILE=free` });
      }
    }
  }
  if (env.APP_PROFILE === "paid") {
    ctx.addIssue({
      code: "custom",
      path: ["APP_PROFILE"],
      message: "APP_PROFILE=paid is documented only and not implemented (plan §3.3)",
    });
  }
});

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    // Only keys and messages; never values (they may be secrets).
    super(`Invalid environment configuration:\n- ${issues.join("\n- ")}`);
    this.name = "EnvError";
  }
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  return result.data;
}

let cached: Env | undefined;

/** Validated environment for the current process (parsed once). */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
