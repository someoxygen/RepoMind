import { type PromptInputV2, answerSystemV2, answerUserMessageV2 } from "./answer.v2";

/**
 * Answer prompt, version 3 (after Stage 4). Same data blocks, citation format,
 * shape and length rules as v2, plus two rules about option and setting
 * defaults. The answer flow also adds, for v3 only, the chunks that assign
 * the options/settings read by the code in the context (defaults.ts); those
 * sources carry defines="name".
 *
 * Why: the Stage 3B axios interceptor answer said the code contradicts the
 * docs. It did not: the code branches on
 * transitional.legacyInterceptorReqResOrdering, whose default (true,
 * lib/defaults/transitional.js:7) was not in the context, and the model
 * guessed it. v2's "the source code is right" rule turned the guess into a
 * firm verdict against the docs.
 *
 *  - rule 10: a default is stated only when a source shows the value
 *    (defaults object, settings file, parameter default, fallback); otherwise
 *    the answer says the behaviour depends on the setting, describes each
 *    value and says the default is not in the sources. A project template
 *    or example config is not the default.
 *  - rule 11: docs vs code: before calling the docs wrong, check whether the
 *    difference is a setting; a firm "the code is right" needs the default.
 */
export const ANSWER_V3_VERSION = "answer.v3";

export interface PromptInputV3 extends PromptInputV2 {
  sources: (PromptInputV2["sources"][number] & { defines?: string[] })[];
}

const DEFAULTS_RULES = [
  "10. Options and settings: when the behaviour asked about depends on an option, flag or setting (the code reads something like `config.x`, `options.x` or `settings.get(\"X\")` and branches on it), look for where its value is set in the sources: a defaults object, a settings module, a constructor or parameter default, or a fallback such as `x ?? true`. A source with defines=\"x\" assigns x. State the default, and the behaviour that follows from it, only when a source shows that value, and cite that source. If no source shows the default, do not guess it and do not deduce it from tests, docs or variable names: say that the behaviour depends on that setting, say briefly what each value does, and say that its default value is not in the sources (if the docs state a default, you may report it as what the docs say). A project template, example or generated config that sets a value is not the library's default: when both appear, give both and say which is which.",
  "11. When docs or README seem to disagree with the code, first check whether the difference comes from an option or setting (rule 10). Say that the code differs from the docs only when the sources show the code path that runs with the default value; if the default is not shown, say that the docs and the code describe different values of that setting and that the sources do not show which one is the default.",
];

export function answerSystemV3(input: Pick<PromptInputV3, "repo" | "commitSha" | "lang" | "intent">): string {
  const v2 = answerSystemV2(input).replace(
    "When docs, README or tests disagree with the source code (a default, an order, a name), the source code is right: describe the code and, if useful, say that the docs describe it differently.",
    "When docs, README or tests disagree with the source code (a default, an order, a name), the source code is right for what it shows: describe the code and, if useful, say that the docs describe it differently; but when the difference depends on an option or setting, rule 11 applies.",
  );
  return input.intent === "overview" ? v2 : `${v2}\n${DEFAULTS_RULES.join("\n")}`;
}

export function answerUserMessageV3(input: PromptInputV3): string {
  // v2's renderer, with defines="..." on the setting-default sources.
  const text = answerUserMessageV2(input);
  let out = text;
  for (const s of input.sources) {
    if (!s.defines?.length) continue;
    const open = `<source id="${s.id}" kind="${s.kind}"`;
    out = out.replace(open, `${open} defines="${s.defines.join(",").replace(/[^\w$,.-]/g, "")}"`);
  }
  return out;
}
