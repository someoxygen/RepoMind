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

/** "model=value,model=value" -> { model: value } */
const csvMap = <T extends z.ZodType>(defaultValue: string, value: T) =>
  z
    .string()
    .default(defaultValue)
    .transform((v, ctx) => {
      const out: Record<string, z.infer<T>> = {};
      for (const pair of v.split(",").map((s) => s.trim()).filter(Boolean)) {
        const [k, raw] = pair.split("=").map((s) => s.trim());
        const parsed = value.safeParse(raw);
        if (!k || !parsed.success) {
          ctx.addIssue({ code: "custom", message: `expected model=value pairs, got "${pair}"` });
          return z.NEVER;
        }
        out[k] = parsed.data as z.infer<T>;
      }
      return out;
    });

const optionalSecret = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? v : undefined));

export const PROFILES = ["fake", "free", "paid"] as const;
export type Profile = (typeof PROFILES)[number];

export const LLM_PROVIDERS = ["fake", "gemini"] as const;
export const EMBEDDING_PROVIDERS = ["fake", "cloudflare"] as const;
export const REPOSITORY_SOURCES = ["fake", "github"] as const;
export type LlmProviderId = (typeof LLM_PROVIDERS)[number];
export type EmbeddingProviderId = (typeof EMBEDDING_PROVIDERS)[number];
export type RepositorySourceId = (typeof REPOSITORY_SOURCES)[number];

/** Each boundary is chosen independently; the profile only sets defaults. */
export const PROFILE_DEFAULTS: Record<Exclude<Profile, "paid">, { llm: LlmProviderId; embedding: EmbeddingProviderId; repository: RepositorySourceId }> = {
  fake: { llm: "fake", embedding: "fake", repository: "fake" },
  free: { llm: "gemini", embedding: "cloudflare", repository: "github" },
};

const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const baseSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),

  APP_PROFILE: z.enum(PROFILES).default("fake"),
  // Per-boundary overrides; empty = the profile's default (see PROFILE_DEFAULTS).
  LLM_PROVIDER: z.preprocess(emptyToUndefined, z.enum(LLM_PROVIDERS).optional()),
  EMBEDDING_PROVIDER: z.preprocess(emptyToUndefined, z.enum(EMBEDDING_PROVIDERS).optional()),
  REPOSITORY_SOURCE: z.preprocess(emptyToUndefined, z.enum(REPOSITORY_SOURCES).optional()),
  DATABASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^postgres(ql)?$/ })),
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
  // Stage 3B review: live answers never use Hydrogen (~107-135 s to first text on the free tier); it is kept for repo analysis.
  LLM_CHAIN_ANSWER: csv("gemini-3.5-flash-lite,gemini-3.1-flash-lite"),
  // After Stage 4: 3.5 Flash-Lite by default (Hydrogen gave 503s and 240 s timeouts on 2026-12-27).
  // Hydrogen stays allowed and is opt-in: LLM_CHAIN_ANALYZE=gemini-4-hydrogen,gemini-3.5-flash-lite.
  LLM_CHAIN_ANALYZE: csv("gemini-3.5-flash-lite"),
  LLM_CHAIN_EXPAND: csv("gemini-3.1-flash-lite"),
  // Stage 5: the eval judge ("does the cited code support the claim"); evals only, never a live request. Runs pin a model.
  LLM_CHAIN_JUDGE: csv("gemini-3.5-flash-lite"),
  EMBEDDING_MODEL: z.string().default("@cf/baai/bge-m3"),
  EMBEDDING_DIM: int(1024).pipe(z.number().positive()),
  LLM_CONTEXT_TOKENS: int(10_000),
  LLM_MAX_OUTPUT_TOKENS: int(1_500),
  /** Per-model output limit; on Gemini it includes thinking tokens (measured in Stage 3B). */
  LLM_MAX_OUTPUT_TOKENS_BY_MODEL: csvMap("gemini-4-hydrogen=4000", z.coerce.number().int().positive()),
  /** Time to the first text chunk before falling back (plan §4.1 timeout). Hydrogen needed ~107 s on the free tier. */
  LLM_FIRST_TEXT_TIMEOUT_MS: csvMap("gemini-4-hydrogen=150000,gemini-3.5-flash-lite=20000,gemini-3.1-flash-lite=15000", z.coerce.number().int().positive()),
  LLM_STREAM_TIMEOUT_MS: int(45_000),
  LLM_THINKING_ANSWER: csvMap("", z.enum(["minimal", "low", "medium", "high", "xhigh"])),
  LLM_THINKING_ANALYZE: csvMap("gemini-4-hydrogen=low", z.enum(["minimal", "low", "medium", "high", "xhigh"])),
  /** Repo analysis (worker only): Hydrogen needed ~107-135 s to first text on the free tier. */
  LLM_FIRST_TEXT_TIMEOUT_ANALYZE_MS: csvMap("gemini-4-hydrogen=240000,gemini-3.5-flash-lite=90000", z.coerce.number().int().positive()),
  LLM_STREAM_TIMEOUT_ANALYZE_MS: int(240_000),
  /** Includes thinking tokens on Gemini. */
  LLM_MAX_OUTPUT_TOKENS_ANALYZE: csvMap("gemini-4-hydrogen=16000,gemini-3.5-flash-lite=12000", z.coerce.number().int().positive()),
  /** Whole ask request (search + every model attempt + stream) must end inside the route's 60 s maxDuration. */
  ASK_DEADLINE_MS: int(55_000),
  /** Query expansion with LLM_CHAIN_EXPAND before search: off | tr (non-English questions only) | all. */
  QUERY_EXPANSION: z.enum(["off", "tr", "all"]).default("off"),

  // Quotas (update from the AI Studio panel)
  QUOTA_GEMINI_4_HYDROGEN_RPM: int(4),
  QUOTA_GEMINI_4_HYDROGEN_RPD: int(16),
  QUOTA_GEMINI_4_HYDROGEN_TPM: int(200_000),
  /** All of Hydrogen's daily requests go to repo analysis (Stage 3B review). */
  QUOTA_GEMINI_4_HYDROGEN_SHARE_ANALYZE: int(16),
  QUOTA_GEMINI_3_5_FLASH_LITE_RPM: int(12),
  QUOTA_GEMINI_3_5_FLASH_LITE_RPD: int(400),
  QUOTA_GEMINI_3_5_FLASH_LITE_TPM: int(200_000),
  QUOTA_GEMINI_3_1_FLASH_LITE_RPM: int(8),
  QUOTA_GEMINI_3_1_FLASH_LITE_RPD: int(400),
  QUOTA_GEMINI_3_1_FLASH_LITE_TPM: int(200_000),
  QUOTA_CF_NEURONS_PER_DAY: int(9_000),
  QUOTA_IP_ASK_PER_DAY: int(10),
  QUOTA_IP_REPO_SUBMIT_PER_MIN: int(5),
  QUOTA_IP_REPO_SUBMIT_PER_DAY: int(20),
  QUOTA_IP_INDEX_PER_DAY: int(3),

  // Local indexing
  GITHUB_TOKEN: optionalSecret,
  NEON_DATABASE_URL: optionalSecret,

  // Paid profile (documented only)
  ANTHROPIC_API_KEY: optionalSecret,
  VOYAGE_API_KEY: optionalSecret,

  // Indexing limits (spec §5.6, plan §7.7). Raising them is a product decision, not a fix.
  INDEX_MAX_ARCHIVE_BYTES: int(50 * 1024 * 1024),
  INDEX_MAX_UNPACKED_BYTES: int(200 * 1024 * 1024),
  INDEX_MAX_FILES: int(1_500),
  INDEX_MAX_FILE_BYTES: int(300 * 1024),
  INDEX_MAX_STORED_TEXT_BYTES: int(40 * 1024 * 1024),
  EMBEDDING_BATCH_SIZE: int(64).pipe(z.number().min(1)),

  // Worker
  WORKER_POLL_MS: int(1_000),
  FAKE_STAGE_MS: int(800),
});

export type Env = z.infer<typeof baseSchema>;

export const envSchema = baseSchema.superRefine((env, ctx) => {
  const production = env.VERCEL_ENV === "production";
  // Stage 6: a Vercel preview deployment gets the same live rules as production (docs/deploy.md).
  const deployed = production || env.VERCEL_ENV === "preview";
  const where = production ? "in production" : "in a Vercel preview";

  if (deployed && env.REGION_CHECK === "off") {
    ctx.addIssue({
      code: "custom",
      path: ["REGION_CHECK"],
      message: `REGION_CHECK=off is not allowed ${where}`,
    });
  }
  // The live site never indexes: the worker runs only locally (plan §10).
  if (deployed && env.INDEXING_ENABLED) {
    ctx.addIssue({ code: "custom", path: ["INDEXING_ENABLED"], message: `INDEXING_ENABLED=false is required ${where}` });
  }
  // Previews stay on saved answers; production turns live answers on only after the header check (plan R16).
  if (env.VERCEL_ENV === "preview" && env.LIVE_ASK_ENABLED) {
    ctx.addIssue({ code: "custom", path: ["LIVE_ASK_ENABLED"], message: "LIVE_ASK_ENABLED=false is required in a Vercel preview" });
  }
  if (production && !env.PUBLIC_BASE_URL) {
    ctx.addIssue({ code: "custom", path: ["PUBLIC_BASE_URL"], message: "PUBLIC_BASE_URL is required in production" });
  }
  if (production && env.PUBLIC_BASE_URL && !env.PUBLIC_BASE_URL.startsWith("https://")) {
    ctx.addIssue({ code: "custom", path: ["PUBLIC_BASE_URL"], message: "PUBLIC_BASE_URL must be an https:// URL in production" });
  }
  // x-vercel-ip-country is only trustworthy when Vercel's proxy overwrites it (Stage 5 security review).
  if (env.REGION_CHECK === "vercel" && env.TRUSTED_PROXY !== "vercel") {
    ctx.addIssue({
      code: "custom",
      path: ["TRUSTED_PROXY"],
      message: "REGION_CHECK=vercel needs TRUSTED_PROXY=vercel: the country header is client-controlled without the platform proxy",
    });
  }
  if (deployed && env.TRUSTED_PROXY !== "vercel") {
    ctx.addIssue({
      code: "custom",
      path: ["TRUSTED_PROXY"],
      message: `TRUSTED_PROXY=vercel is required ${where} (per-IP limits)`,
    });
  }
  if (deployed && env.APP_PROFILE === "fake") {
    ctx.addIssue({
      code: "custom",
      path: ["APP_PROFILE"],
      message: `APP_PROFILE=fake is not allowed ${where}`,
    });
  }
  if (deployed && !env.IP_HASH_SECRET) {
    ctx.addIssue({
      code: "custom",
      path: ["IP_HASH_SECRET"],
      message: `IP_HASH_SECRET is required ${where}`,
    });
  }
  if (env.IP_HASH_SECRET && env.IP_HASH_SECRET.length < 32) {
    ctx.addIssue({
      code: "custom",
      path: ["IP_HASH_SECRET"],
      message: "IP_HASH_SECRET must be at least 32 characters",
    });
  }

  if (env.APP_PROFILE !== "paid") {
    const defaults = PROFILE_DEFAULTS[env.APP_PROFILE];
    const llm = env.LLM_PROVIDER ?? defaults.llm;
    const embedding = env.EMBEDDING_PROVIDER ?? defaults.embedding;
    const repository = env.REPOSITORY_SOURCE ?? defaults.repository;
    const requireKeys = (keys: readonly (keyof Env)[], reason: string) => {
      for (const key of keys) {
        if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when ${reason}` });
      }
    };
    if (llm === "gemini") requireKeys(["GEMINI_API_KEY"], "LLM_PROVIDER=gemini");
    if (embedding === "cloudflare") requireKeys(["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"], "EMBEDDING_PROVIDER=cloudflare");
    if (deployed && (llm === "fake" || embedding === "fake" || repository === "fake")) {
      ctx.addIssue({ code: "custom", path: ["APP_PROFILE"], message: `fake providers are not allowed ${where}` });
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

export interface ProviderChoice {
  llm: LlmProviderId;
  embedding: EmbeddingProviderId;
  repository: RepositorySourceId;
}

/** Effective provider per boundary (profile default unless overridden). */
export function providerChoice(env: Env): ProviderChoice {
  if (env.APP_PROFILE === "paid") throw new EnvError(["APP_PROFILE: paid is documented only"]);
  const d = PROFILE_DEFAULTS[env.APP_PROFILE];
  return { llm: env.LLM_PROVIDER ?? d.llm, embedding: env.EMBEDDING_PROVIDER ?? d.embedding, repository: env.REPOSITORY_SOURCE ?? d.repository };
}

/** "", whitespace, or only a comment ("# ..."), e.g. `KEY=   # note` read by a loader that keeps comments. */
function blankKind(raw: string | undefined): "missing" | "empty" | "comment" | null {
  if (raw === undefined) return "missing";
  const v = raw.trim();
  if (v === "") return "empty";
  if (v.startsWith("#")) return "comment";
  return null;
}

/**
 * A required key whose .env line is empty or holds only a comment gets one clear
 * message instead of a type error. Keys and line shapes only; never values.
 */
function explain(issue: { path: PropertyKey[]; message: string }, source: Record<string, string | undefined>): string {
  const key = String(issue.path[0] ?? "");
  const kind = key ? blankKind(source[key]) : null;
  if (kind === "empty" || kind === "comment") {
    const why = /is required( when .+| in production| in a Vercel preview)$/.exec(issue.message)?.[1] ?? "";
    const shape = kind === "comment" ? "has only a comment after '='" : "has no value after '='";
    return `${key}: is empty (its line ${shape}) but it is required${why}. Put the value right after '=' and keep comments on their own line.`;
  }
  return `${issue.path.join(".") || "(root)"}: ${issue.message}`;
}

/** Secrets never contain whitespace: an inline comment was most likely read as part of the value. */
const SECRET_KEYS = ["IP_HASH_SECRET", "GEMINI_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY", "VOYAGE_API_KEY"] as const;

export function parseEnv(source: Record<string, string | undefined>): Env {
  // Comment-only values mean "unset" (some loaders keep `# ...` when the value is empty).
  const cleaned: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(source)) cleaned[k] = blankKind(v) === "comment" ? "" : v;
  const issues: string[] = [];
  for (const key of SECRET_KEYS) {
    const v = cleaned[key]?.trim();
    if (v && /\s/.test(v)) issues.push(`${key}: contains whitespace. If a comment follows the value on the same line, move the comment to its own line.`);
  }
  const result = envSchema.safeParse(cleaned);
  if (!result.success) issues.push(...result.error.issues.map((i) => explain(i, source)));
  if (issues.length > 0) throw new EnvError(issues);
  return result.data!;
}

let cached: Env | undefined;

/** Validated environment for the current process (parsed once). */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
