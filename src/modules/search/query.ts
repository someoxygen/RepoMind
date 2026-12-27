import { splitIdentifier } from "@/modules/indexing";

/**
 * Query analysis without an LLM (Stage 3A). Stage 3B adds query expansion on
 * top; these functions stay the fallback when expansion fails.
 */

export type QueryLang = "tr" | "en";
export type QueryIntent = "code" | "docs";

const TR_CHARS = /[çğıöşüÇĞİÖŞÜ]/;
const TR_WORDS = /\b(nasıl|neden|hangi|nedir|ne zaman|için|ile|ve|bir|bu|mı|mi|mu|mü|olarak|göre|kaç)\b/i;

/** Heuristic (plan §9.3): Turkish letters or common Turkish words, else English. */
export function detectQueryLang(text: string): QueryLang {
  return TR_CHARS.test(text) || TR_WORDS.test(text) ? "tr" : "en";
}

/**
 * "docs" when the question is asked from a user's point of view (how do I /
 * how can I / install / upgrade / configure ...), "code" when it asks how
 * the project itself does something. Code questions prefer source files;
 * docs questions do not (plan §9, Stage 3A step 7).
 */
const DOCS_EN = /\b(how (do|can|should|would) (i|we|you)|how to|what should i|should i|can i|i (want|need) to|install(ing|ation)?|set ?up|getting started|upgrad(e|ing)|migrat(e|ing|ion)|breaking changes?|tutorial|guide|documentation|docs|example|usage|best practice|recommended)\b/i;
// Turkish: first-person forms (kurarım, yapmalıyım, sınırlayabilirim, ele almam) and docs words.
// Passive forms (ayarlanıyor, hesaplanıyor) ask how the code does it and stay "code".
const DOCS_TR = /(\p{L}+(arım|erim|ırım|irim|urum|ürüm|malıyım|meliyim|abilirim|ebilirim|alım|elim)|\b(ele almam|kullanmam|yapmam)|nasıl (yazılır|kurulur|kullanılır|yapılandırılır)|kurulum|kılavuz|dokümantasyon|belgeler)(?![\p{L}])/iu;

export function detectQueryIntent(text: string): QueryIntent {
  return DOCS_EN.test(text) || DOCS_TR.test(text) ? "docs" : "code";
}

/** Question words and fillers in both languages; they never decide a search. */
const STOP = new Set(
  (
    "a an the and or but if then else of to in on at by for with from into onto over under as is are was were be been being do does did done doing have has had " +
    "how what which who whom whose when where why can could should would will shall may might must it its this that these those there their them they we you your " +
    "i me my our us he she his her not no yes so such than too very just also only about after before between both each few more most other some any all " +
    "get gets got use used uses using make makes made way work works like one two way out up down off again once same own new"
  ).split(" ").concat(
    (
      "ve veya ile ya da de da bir bu şu o için gibi göre kadar olarak olan nasıl neden niçin hangi hangisi nedir ne zaman kaç mı mi mu mü " +
      "ben biz sen siz onlar var yok çok daha en her bazı tüm ise ama fakat ancak sonra önce arasında içinde üzerinde şekilde " +
      "ediliyor ediyor yapılıyor oluyor oluşturuyor çalışıyor çalıştırılıyor kullanılıyor kullanıyor alınıyor veriliyor geçiyor ilgili tek birlikte"
    ).split(" "),
  ),
);

/** Max FTS terms (plan §9.1). */
export const MAX_TERMS = 24;

export interface QueryTerms {
  /** Lowercased words for to_tsquery (stop words removed, light English stemming, prefix match). */
  words: string[];
  /** Candidate symbol and file names: words plus joined neighbours ("body limit" -> "bodylimit"). */
  names: string[];
  /** Raw code-like tokens (camelCase, snake_case, dotted, backticked). */
  codeTokens: string[];
}

const CODE_TOKEN = /`([^`]+)`|\b([A-Za-z_$][\w$]*(?:[._-][\w$]+)+|[a-z]+[A-Z][\w$]*|[A-Z][a-z]+[A-Z][\w$]*|[A-Z]{2,}[a-z]*|[a-z]+_[a-z_]+)\b/g;

/** English suffixes only (code is English); Turkish words are kept whole. */
export function stem(word: string): string {
  if (!/^[a-z0-9]+$/.test(word) || word.length < 5) return word;
  if (/ies$|ied$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/ing$/.test(word) && word.length >= 6) return word.slice(0, -3);
  if (/ed$/.test(word)) return word.slice(0, -2);
  if (/(ches|shes|sses|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (/[^s]s$/.test(word)) return word.slice(0, -1);
  return word;
}

export function queryTerms(text: string): QueryTerms {
  const codeTokens = [...text.matchAll(CODE_TOKEN)].map((m) => (m[1] ?? m[2])!).filter((t) => t.length >= 2);
  // Turkish suffixes after an apostrophe belong to the word before it: token'ları -> token.
  const plain = text.replace(/['’]\p{L}+/gu, " ").toLowerCase();
  const raw = plain.split(/[^\p{L}\p{N}_$]+/u).filter(Boolean);
  const words: string[] = [];
  const add = (w: string) => {
    if (w.length < 2 || STOP.has(w) || words.includes(w)) return;
    words.push(w);
  };
  for (const t of codeTokens) {
    add(t.toLowerCase().replace(/[^\p{L}\p{N}_$]/gu, ""));
    splitIdentifier(t).forEach((p) => add(stem(p)));
  }
  for (const w of raw) add(stem(w));

  const kept = raw.filter((w) => w.length >= 2 && !STOP.has(w));
  const names = new Set(words);
  for (let i = 0; i + 1 < kept.length; i++) names.add(`${kept[i]}${kept[i + 1]}`);
  for (const t of codeTokens) names.add(t.toLowerCase().replace(/[^a-z0-9_$]/g, ""));
  return { words: words.slice(0, MAX_TERMS), names: [...names].filter((n) => n.length >= 3), codeTokens };
}

/**
 * OR query for to_tsquery('simple', ...): every term is reduced to letters,
 * digits and underscore (no operators can be injected) and prefix-matched
 * when it is long enough to be specific. AND would return nothing for long
 * natural-language questions (plan §9.1).
 */
export function buildTsQuery(words: readonly string[]): string | null {
  const parts = words
    .map((w) => w.replace(/[^\p{L}\p{N}_]/gu, ""))
    .filter((w) => w.length >= 2)
    .map((w) => (w.length >= 4 ? `${w}:*` : w));
  return parts.length ? [...new Set(parts)].join(" | ") : null;
}
