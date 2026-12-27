import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { Language, Parser } from "web-tree-sitter";

/**
 * web-tree-sitter (WASM) loader. No native build, identical on Windows and Linux.
 * Grammar .wasm files come from the official grammar npm packages.
 */
export type GrammarId = "typescript" | "tsx" | "javascript" | "python";

const require = createRequire(import.meta.url);
const GRAMMAR_FILES: Record<GrammarId, [pkg: string, file: string]> = {
  typescript: ["tree-sitter-typescript", "tree-sitter-typescript.wasm"],
  tsx: ["tree-sitter-typescript", "tree-sitter-tsx.wasm"],
  javascript: ["tree-sitter-javascript", "tree-sitter-javascript.wasm"],
  python: ["tree-sitter-python", "tree-sitter-python.wasm"],
};

/**
 * Package directories are resolved at runtime and .wasm files are read as
 * bytes, so bundlers (Next.js/Turbopack) never treat them as WASM imports.
 * The turbopackIgnore comments keep these runtime-only paths out of the
 * server trace: without them Turbopack traces the whole project (docs, tests,
 * screenshots) into every function that imports the indexing module. Web
 * routes never parse (indexing runs in the local worker), so no grammar file
 * is deployed; outputFileTracingExcludes in next.config.ts drops the debug
 * build of web-tree-sitter. Checked by `pnpm build:trace`.
 */
const packageDir = (pkg: string) => dirname(require.resolve(/* turbopackIgnore: true */ pkg === "web-tree-sitter" ? pkg : `${pkg}/package.json`));

let initPromise: Promise<void> | undefined;
const languages = new Map<GrammarId, Promise<Language>>();

function init(): Promise<void> {
  initPromise ??= Parser.init({
    locateFile: (file: string) => join(/* turbopackIgnore: true */ packageDir("web-tree-sitter"), file),
  });
  return initPromise;
}

export async function loadGrammar(id: GrammarId): Promise<Language> {
  await init();
  let lang = languages.get(id);
  if (!lang) {
    const [pkg, file] = GRAMMAR_FILES[id];
    lang = readFile(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ packageDir(pkg), file)).then((bytes) => Language.load(new Uint8Array(bytes)));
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
