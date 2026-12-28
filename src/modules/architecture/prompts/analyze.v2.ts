import { glossaryRule } from "../tr-terms";
import { type AnalysisPromptInput, analyzeSystem as analyzeSystemV1 } from "./analyze.v1";

/**
 * analyze.v2 = analyze.v1 + a Turkish term list (Stage 5): established English
 * terms (promise, interceptor) instead of literal translations, "istek gönderimi"
 * for sending a request. The user message, schema and repair message are v1's.
 */
export const ANALYZE_PROMPT_VERSION = "analyze.v2";
export { ANALYZE_SCHEMA, MAX_MOVES, analyzeUserMessage, repairMessage, type AnalysisPromptInput, type AnalysisPromptModule } from "./analyze.v1";

export function analyzeSystem(input: Pick<AnalysisPromptInput, "owner" | "name" | "commitSha">): string {
  return `${analyzeSystemV1(input)}\n9. ${glossaryRule()}`;
}
