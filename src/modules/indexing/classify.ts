/**
 * File kinds for search (Stage 3A): source, test, docs, config. Pure and
 * path-only, so it can be recomputed for existing snapshots without touching
 * chunks or embeddings (FILE_CLASS_VERSION marks which rules a snapshot has).
 *
 * Docs that are translations of each other share a `docGroup` (the path with
 * the language marker removed) and carry `docLang`; untranslated or base
 * pages have `docLang: null`. Search shows at most one page per group.
 */
export const FILE_KINDS = ["source", "test", "docs", "config"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** Bump when the rules below change; `pnpm search:classify` then updates old snapshots. */
export const FILE_CLASS_VERSION = "fc1";

export interface FileClass {
  kind: FileKind;
  docGroup: string | null;
  docLang: string | null;
}

const TEST_DIRS = new Set(["test", "tests", "__tests__", "__test__", "spec", "specs", "e2e", "runtime-tests", "tests_typing", "test-d", "benchmarks", "benchmark", "bench", "perf-measures", "fixtures", "__fixtures__", "__mocks__"]);
const TEST_NAME = [/\.(test|spec|bench|test-d)\.[^.]+$/i, /^test_.+\.py$/, /_test\.(py|go|rb)$/, /^conftest\.py$/];

const DOC_EXT = /\.(md|mdx|markdown|rst|txt|adoc|asciidoc|textile)$/i;
const DOC_NAMES = /^(readme|changelog|changes|history|news|license|licence|copying|authors|contributors|contributing|code_of_conduct|security|notice|maintainers|install|upgrading|migration)(\.|$)/i;
const DOC_DIRS = new Set(["docs", "doc", "documentation", "examples", "example", "sandbox", "guide", "guides"]);

const CONFIG_EXT = /\.(json|jsonc|json5|ya?ml|toml|ini|cfg|cff|conf|properties|lock|editorconfig|env|plist|xml)$/i;
const CONFIG_NAMES = [
  /^\./, // dotfiles: .gitignore, .prettierrc, .npmrc ...
  /^(makefile|dockerfile|procfile|justfile|gemfile|rakefile|vagrantfile|codeowners|bunfig\.toml)$/i,
  /\.config\.[cm]?[jt]sx?$/i, // vite.config.ts, eslint.config.js ...
  /^(gulpfile|gruntfile|webpack\.config|rollup\.config|babel\.config|jest\.config)\./i,
  /^(setup\.py|noxfile\.py|fabfile\.py|manage\.py)$/i,
  /^tsconfig(\..+)?\.json$/i,
];
const CONFIG_DIRS = new Set([".github", ".circleci", ".husky", ".vscode", ".devcontainer", ".gitlab", ".changeset"]);

/** ISO 639-1 codes seen in docs trees, with optional region (zh-CN, pt_BR). "en" marks the base language. */
const LANGS = new Set(["ar", "bg", "bn", "ca", "cs", "da", "de", "el", "en", "es", "et", "fa", "fi", "fr", "he", "hi", "hu", "id", "it", "ja", "ko", "lt", "lv", "ms", "nl", "no", "pl", "pt", "ro", "ru", "sk", "sl", "sr", "sv", "th", "tr", "uk", "ur", "vi", "zh"]);
const LANG_RE = /^([a-z]{2})(?:[-_]([a-z]{2}|hans|hant))?$/i;

function langOf(token: string): string | null {
  const m = LANG_RE.exec(token);
  if (!m || !LANGS.has(m[1]!.toLowerCase())) return null;
  return m[2] ? `${m[1]!.toLowerCase()}-${m[2].toLowerCase()}` : m[1]!.toLowerCase();
}

export function classifyFile(path: string): FileClass {
  const segments = path.split("/");
  const name = segments[segments.length - 1]!;
  const dirs = segments.slice(0, -1).map((d) => d.toLowerCase());
  const kind = fileKind(name, dirs);
  if (kind !== "docs") return { kind, docGroup: null, docLang: null };
  return { kind, ...docTranslation(segments) };
}

function fileKind(name: string, dirs: string[]): FileKind {
  if (dirs.some((d) => TEST_DIRS.has(d)) || TEST_NAME.some((re) => re.test(name))) return "test";
  if (DOC_EXT.test(name) || DOC_NAMES.test(name)) return "docs";
  if (dirs.some((d) => CONFIG_DIRS.has(d)) || CONFIG_EXT.test(name) || CONFIG_NAMES.some((re) => re.test(name))) return "config";
  if (dirs.some((d) => DOC_DIRS.has(d))) return "docs";
  return "source";
}

/**
 * docs/zh/pages/a.md -> group docs/pages/a.md, lang zh; README.zh-CN.md ->
 * group README.md, lang zh-cn. Only one marker is taken (the first directory,
 * else the file name), and never the first path segment (a top-level "es/"
 * folder is more likely ES modules than Spanish).
 */
function docTranslation(segments: string[]): { docGroup: string; docLang: string | null } {
  for (let i = 1; i < segments.length - 1; i++) {
    const lang = langOf(segments[i]!);
    if (lang) return { docGroup: [...segments.slice(0, i), ...segments.slice(i + 1)].join("/"), docLang: lang };
  }
  const name = segments[segments.length - 1]!;
  const m = /^(.+?)[._]([a-z]{2}(?:[-_][a-z]{2,4})?)(\.[a-z0-9]+)$/i.exec(name);
  const lang = m ? langOf(m[2]!) : null;
  if (m && lang) return { docGroup: [...segments.slice(0, -1), `${m[1]}${m[3]}`].join("/"), docLang: lang };
  return { docGroup: segments.join("/"), docLang: null };
}
