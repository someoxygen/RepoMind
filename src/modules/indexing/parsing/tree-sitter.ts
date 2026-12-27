import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Language, Parser } from "web-tree-sitter";

/**
 * web-tree-sitter (WASM) loader. No native build, identical on Windows and Linux.
 * Grammar .wasm files come from the official grammar npm packages.
 */
export type GrammarId = "typescript" | "tsx" | "javascript" | "python";

const require = createRequire(import.meta.url);
const GRAMMAR_FILES: Record<GrammarId, string> = {
  typescript: "tree-sitter-typescript/tree-sitter-typescript.wasm",
  tsx: "tree-sitter-typescript/tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript/tree-sitter-javascript.wasm",
  python: "tree-sitter-python/tree-sitter-python.wasm",
};

let initPromise: Promise<void> | undefined;
const languages = new Map<GrammarId, Promise<Language>>();

function init(): Promise<void> {
  initPromise ??= Parser.init({
    locateFile: (file: string) => require.resolve(`web-tree-sitter/${file}`),
  });
  return initPromise;
}

export async function loadGrammar(id: GrammarId): Promise<Language> {
  await init();
  let lang = languages.get(id);
  if (!lang) {
    lang = readFile(require.resolve(GRAMMAR_FILES[id])).then((bytes) => Language.load(new Uint8Array(bytes)));
    languages.set(id, lang);
  }
  return lang;
}

export async function createParser(id: GrammarId): Promise<Parser> {
  const language = await loadGrammar(id); // runs Parser.init() first
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

export { Parser };
export type { Language };
