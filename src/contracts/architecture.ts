import { z } from "zod";

/**
 * Stage 4 shapes shared by the analyzing step, the route handlers and the
 * Summary / Architecture tabs. Pure Zod, no server imports.
 */

export const localized = z.object({ tr: z.string(), en: z.string() });
export type LocalizedText = z.infer<typeof localized>;

/** A place in the snapshot that backs a fact: file path (always exists in the snapshot) and optional 1-based line. */
export const sourceRef = z.object({ path: z.string(), line: z.number().int().positive().optional() });
export type SourceRef = z.infer<typeof sourceRef>;

export const TECH_CATEGORIES = ["language", "runtime", "framework", "library", "test", "build", "lint", "tool"] as const;
export const technology = z.object({
  name: z.string(),
  version: z.string().nullable(),
  category: z.enum(TECH_CATEGORIES),
  source: sourceRef,
});
export type Technology = z.infer<typeof technology>;

export const ENTRY_KINDS = ["main", "module", "types", "browser", "exports", "bin", "script", "python_main"] as const;
export const entryPoint = z.object({
  kind: z.enum(ENTRY_KINDS),
  /** e.g. "exports .", "bin axios", "scrapy (console script)". */
  label: z.string(),
  /** The value as written in the manifest. */
  declared: z.string(),
  /** A file of the snapshot, or null (built output that is not in the repo). */
  path: z.string().nullable(),
  /** path was derived (dist/x.js -> src/x.ts), not written in the manifest. */
  inferred: z.boolean(),
  source: sourceRef,
});
export type EntryPoint = z.infer<typeof entryPoint>;

export const languageShare = z.object({ language: z.string(), files: z.number().int(), lines: z.number().int(), share: z.number() });
export type LanguageShare = z.infer<typeof languageShare>;

export const repoFacts = z.object({
  technologies: z.array(technology),
  /** Dev dependencies not in the known-tools table: counted, not listed. */
  otherDevDependencies: z.number().int(),
  entryPoints: z.array(entryPoint),
  entryPointsTotal: z.number().int(),
  languages: z.array(languageShare),
  manifests: z.array(z.string()),
  /** SPDX id from the manifest, or recognised from the LICENSE file text. */
  license: z.object({ spdx: z.string(), source: sourceRef }).nullable().default(null),
});
export type RepoFacts = z.infer<typeof repoFacts>;

const claim = localized.extend({ sources: z.array(z.string()) });
export const llmCall = z.object({
  model: z.string(),
  attempt: z.number().int(),
  purpose: z.enum(["analyze", "repair"]),
  ms: z.number().int(),
  msToFirstText: z.number().int().nullable(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  thoughtTokens: z.number().int(),
  outcome: z.enum(["valid", "invalid", "error"]),
  errors: z.array(z.string()),
  /** Models the router tried or skipped before this one (503, quota, cooldown...). Each tried model counts against its quota. */
  skipped: z.array(z.object({ model: z.string(), reason: z.string() })).default([]),
});
export type LlmCallRecord = z.infer<typeof llmCall>;

export const repoAnalysis = z.object({
  version: z.string(),
  facts: repoFacts,
  llm: z
    .object({
      model: z.string(),
      prompt: z.string(),
      purpose: claim,
      highlights: z.array(claim),
      readingOrder: z.array(z.object({ path: z.string(), reason: localized })),
      movesApplied: z.array(z.object({ file: z.string(), from: z.string(), to: z.string(), reason: z.string() })),
      /** What validation removed after the last call (unknown paths, bad moves, ...). */
      dropped: z.array(z.string()),
    })
    .nullable(),
  calls: z.array(llmCall),
  /** The last analysis attempt; "kept_previous" = the LLM failed and the earlier good analysis stayed. */
  attempt: z.object({ at: z.string(), outcome: z.enum(["llm", "fallback", "kept_previous", "no_llm"]), error: z.string().nullable() }),
});
export type RepoAnalysis = z.infer<typeof repoAnalysis>;

export const summaryResponse = z.object({
  repository: z.object({ owner: z.string(), name: z.string(), description: z.string().nullable(), licenseSpdx: z.string().nullable() }),
  commitSha: z.string(),
  analysis: repoAnalysis.nullable(),
  moduleCount: z.number().int(),
});
export type SummaryResponse = z.infer<typeof summaryResponse>;

export const MODULE_KINDS = ["code", "tests", "other"] as const;
export const architectureModule = z.object({
  slug: z.string(),
  name: localized,
  description: localized.nullable(),
  kind: z.enum(MODULE_KINDS),
  origin: z.enum(["folder", "llm_adjusted"]),
  pathPatterns: z.array(z.string()),
  files: z.array(z.string()),
});
export type ArchitectureModule = z.infer<typeof architectureModule>;

export const moduleEdge = z.object({
  from: z.string(),
  to: z.string(),
  /** File-level import lines between the two modules. */
  count: z.number().int(),
  runtime: z.number().int(),
  typeOnly: z.number().int(),
  /** Both ends are in the same runtime cycle (strongly connected group). */
  inCycle: z.boolean(),
  /** The target also imports the source at runtime (a direct two-module cycle). */
  mutual: z.boolean(),
});
export type ModuleEdge = z.infer<typeof moduleEdge>;

export const architectureResponse = z.object({
  modules: z.array(architectureModule),
  edges: z.array(moduleEdge),
  /** Strongly connected module groups (size > 1) over runtime imports. */
  cycles: z.array(z.array(z.string())),
  internalImports: z.number().int(),
  /** Code files (TS/JS/Python) in no module; modules hold code files only, so this should be 0. */
  unassignedFiles: z.number().int(),
});
export type ArchitectureResponse = z.infer<typeof architectureResponse>;

export const edgeImport = z.object({ source: z.string(), line: z.number().int(), /** Last line of a multi-line import statement (= line for one-line imports). */ endLine: z.number().int(), specifier: z.string(), target: z.string(), kind: z.string(), typeOnly: z.boolean() });
export const edgeImportsResponse = z.object({ from: z.string(), to: z.string(), total: z.number().int(), imports: z.array(edgeImport) });
export type EdgeImportsResponse = z.infer<typeof edgeImportsResponse>;
