/**
 * Turkish terms for the repository analysis (Stage 5). Developers read the
 * Turkish texts, so established English terms stay as they are used in Turkish
 * software writing instead of literal translations ("vaat" for promise,
 * "araya giren" for interceptor). The glossary goes into the prompt; `fixTurkish`
 * applies the same choices deterministically to every Turkish text the model
 * returns, so a new analysis keeps them even when the model ignores the rule.
 */
export const TR_GLOSSARY: readonly { en: string; tr: string }[] = [
  { en: "promise, promise-based", tr: "promise, promise tabanlı (not \"vaat\")" },
  { en: "interceptor", tr: "interceptor (not \"araya giren\"); suffixes with an apostrophe: interceptor'lar, interceptor'ları" },
  { en: "middleware", tr: "middleware" },
  { en: "request dispatch / sending", tr: "istek gönderimi (not \"istek yönlendirme\"; yönlendirme means routing)" },
  { en: "routing", tr: "yönlendirme" },
  { en: "documentation", tr: "dokümantasyon (not \"dökümantasyon\")" },
];

/** One rule line for the prompt. */
export function glossaryRule(): string {
  return `Turkish terms: ${TR_GLOSSARY.map((g) => `${g.en} -> ${g.tr}`).join("; ")}.`;
}

type Fix = [RegExp, string | ((...m: string[]) => string)];

/** "interceptor" is read with back vowels: a suffix taken from "giren" changes its vowels (e->a, i->ı, ü->u, ö->o). */
const back = (suffix: string) => suffix.replace(/[eiüö]/g, (v) => ({ e: "a", i: "ı", ü: "u", ö: "o" })[v]!);

const FIXES: Fix[] = [
  // "vaat (promise) tabanlı", "vaat tabanlı", "promise (vaat) tabanlı" -> "promise tabanlı"
  [/(?<!\p{L})[Vv]aat\s*\(\s*promise\s*\)/gu, "promise"],
  [/(?<!\p{L})promise\s*\(\s*vaat\s*\)/giu, "promise"],
  [/(?<!\p{L})([Vv])aat tabanlı/gu, (_m, v: string) => (v === "V" ? "Promise tabanlı" : "promise tabanlı")],
  // "araya giren(ler)(i/e/in/le…)", "araya girici(ler)…" -> "interceptor('lar…)"
  [/(?<!\p{L})([Aa])raya gir(?:en|ici)ler(?:\s*\(\s*interceptors?\s*\))?([a-zçğıöşü]*)(?:\s*\(\s*interceptors?\s*\))?/gu, (_m, a: string, suf: string) => `${a === "A" ? "I" : "i"}nterceptor'lar${back(suf)}`],
  [/(?<!\p{L})([Aa])raya gir(?:en|ici)(?:\s*\(\s*interceptor\s*\))?([a-zçğıöşü]*)(?:\s*\(\s*interceptors?\s*\))?/gu, (_m, a: string, suf: string) => `${a === "A" ? "I" : "i"}nterceptor${suf ? `'${back(suf)}` : ""}`],
  [/(?<!\p{L})interceptor(?:'?lar)?\s*\(\s*araya gir[a-zçğıöşü]*\s*\)/giu, (m) => m.replace(/\s*\(.*\)$/, "")],
  [/(?<!\p{L})([Dd])ökümantasyon/gu, (_m, d: string) => `${d}okümantasyon`],
  // "istek yönlendirme" is right for routing (hono, the fixture) and wrong for sending a request (axios's
  // dispatchRequest): only the prompt glossary covers it, never a blind replacement.
];

/** Applies the glossary to a Turkish text; code in backticks is left as it is. */
export function fixTurkish(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 === 1 ? part : FIXES.reduce((s, [re, to]) => s.replace(re, to as never), part)))
    .join("");
}

/** Applies `fixTurkish` to every `tr` string in a JSON value (analysis objects, module names). */
export function fixTurkishDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => fixTurkishDeep(v)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "tr" && typeof v === "string" ? fixTurkish(v) : fixTurkishDeep(v)])) as T;
  }
  return value;
}
