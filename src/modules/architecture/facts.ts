import type { EntryPoint, LanguageShare, RepoFacts, Technology } from "@/contracts/architecture";

/**
 * Deterministic repo facts (Stage 4): technologies and entry points read from
 * manifests (package.json, pyproject.toml, setup.cfg, requirements*.txt,
 * jsr.json/deno.json, tsconfig.json, __main__.py) and the language split.
 * Pure: same files, same facts. Every fact points at the manifest line it
 * came from; an entry point's `path` is set only when that file exists.
 */

export interface FactFile {
  path: string;
  /** Text content (manifests only need it); null for files not loaded. */
  content: string | null;
  language: string | null;
  lineCount: number;
  /** Counted in the language split (code files). */
  code: boolean;
}

export const MAX_ENTRY_POINTS = 8;

/** Known dev tools (devDependencies, [tool.*] tables, build backends). Unknown dev dependencies are only counted. */
const KNOWN_TOOLS: Record<string, { name: string; category: Technology["category"] }> = {
  typescript: { name: "TypeScript", category: "language" },
  vitest: { name: "Vitest", category: "test" },
  jest: { name: "Jest", category: "test" },
  mocha: { name: "Mocha", category: "test" },
  karma: { name: "Karma", category: "test" },
  "@playwright/test": { name: "Playwright", category: "test" },
  playwright: { name: "Playwright", category: "test" },
  "@vitest/browser": { name: "Vitest browser mode", category: "test" },
  eslint: { name: "ESLint", category: "lint" },
  prettier: { name: "Prettier", category: "lint" },
  "@biomejs/biome": { name: "Biome", category: "lint" },
  rollup: { name: "Rollup", category: "build" },
  vite: { name: "Vite", category: "build" },
  webpack: { name: "webpack", category: "build" },
  esbuild: { name: "esbuild", category: "build" },
  tsup: { name: "tsup", category: "build" },
  tsx: { name: "tsx", category: "tool" },
  "@babel/core": { name: "Babel", category: "build" },
  vitepress: { name: "VitePress", category: "tool" },
  wrangler: { name: "Wrangler (Cloudflare)", category: "tool" },
  // Python [tool.*] tables and build backends
  pytest: { name: "pytest", category: "test" },
  tox: { name: "tox", category: "test" },
  coverage: { name: "coverage.py", category: "test" },
  mypy: { name: "mypy", category: "lint" },
  ruff: { name: "Ruff", category: "lint" },
  black: { name: "Black", category: "lint" },
  isort: { name: "isort", category: "lint" },
  pylint: { name: "Pylint", category: "lint" },
  "hatchling.build": { name: "Hatchling", category: "build" },
  hatch: { name: "Hatch", category: "build" },
  "setuptools.build_meta": { name: "setuptools", category: "build" },
  setuptools: { name: "setuptools", category: "build" },
  "poetry.core.masonry.api": { name: "Poetry", category: "build" },
  poetry: { name: "Poetry", category: "build" },
  "flit_core.buildapi": { name: "Flit", category: "build" },
  "pdm.backend": { name: "PDM", category: "build" },
  "bumpversion": { name: "bump-my-version", category: "tool" },
};

export function repoFacts(files: FactFile[]): RepoFacts {
  const exists = new Set(files.map((f) => f.path));
  const tech: Technology[] = [];
  const entries: EntryPoint[] = [];
  const manifests: string[] = [];
  let otherDev = 0;
  let entryTotal = 0;
  const byPath = new Map(files.map((f) => [f.path, f]));
  // Root manifests only: nested ones (docs/package.json, examples/) describe side projects.
  const root = (name: string) => byPath.get(name);

  const pkg = root("package.json");
  if (pkg?.content) {
    manifests.push(pkg.path);
    const r = fromPackageJson(pkg.path, pkg.content, exists);
    tech.push(...r.tech);
    entries.push(...r.entries);
    otherDev += r.otherDev;
    entryTotal += r.entryTotal;
  }
  if (root("tsconfig.json") && !tech.some((t) => t.name === "TypeScript")) tech.push({ name: "TypeScript", version: null, category: "language", source: { path: "tsconfig.json" } });
  for (const name of ["jsr.json", "deno.json", "deno.jsonc"]) {
    const f = root(name);
    if (!f) continue;
    manifests.push(f.path);
    tech.push({ name: name === "jsr.json" ? "JSR (JavaScript Registry)" : "Deno", version: null, category: "tool", source: { path: f.path } });
  }
  const py = root("pyproject.toml");
  if (py?.content) {
    manifests.push(py.path);
    const r = fromPyproject(py.path, py.content, exists);
    tech.push(...r.tech);
    entries.push(...r.entries);
    entryTotal += r.entries.length;
  }
  const cfg = root("setup.cfg");
  if (cfg?.content) {
    manifests.push(cfg.path);
    const r = fromSetupCfg(cfg.path, cfg.content, exists);
    entries.push(...r.filter((e) => !entries.some((x) => x.label === e.label)));
    entryTotal += r.length;
  }
  for (const f of files) {
    if (!/^requirements[^/]*\.txt$/.test(f.path) || !f.content) continue;
    manifests.push(f.path);
    f.content.split("\n").forEach((raw, i) => {
      const line = raw.replace(/#.*/, "").trim();
      const m = /^([A-Za-z0-9_.-]+)\s*(\[[^\]]*\])?\s*([<>=!~].*)?$/.exec(line);
      if (m && !line.startsWith("-") && !tech.some((t) => t.name.toLowerCase() === m[1]!.toLowerCase())) tech.push({ name: m[1]!, version: m[3]?.trim() ?? null, category: "library", source: { path: f.path, line: i + 1 } });
    });
  }
  // python -m <package>: top-level packages with __main__.py
  for (const f of files) {
    if (!/^[^/]+\/__main__\.py$/.test(f.path)) continue;
    entryTotal++;
    entries.push({ kind: "python_main", label: `python -m ${f.path.split("/")[0]}`, declared: f.path, path: f.path, inferred: false, source: { path: f.path, line: 1 } });
  }

  return {
    license: detectLicense(files),
    technologies: dedupeTech(tech),
    otherDevDependencies: otherDev,
    entryPoints: entries.slice(0, MAX_ENTRY_POINTS),
    entryPointsTotal: Math.max(entryTotal, entries.length),
    languages: languageSplit(files),
    manifests,
  };
}

export function languageSplit(files: FactFile[]): LanguageShare[] {
  const by = new Map<string, { files: number; lines: number }>();
  for (const f of files) {
    if (!f.code || !f.language) continue;
    const g = by.get(f.language) ?? { files: 0, lines: 0 };
    g.files++;
    g.lines += f.lineCount;
    by.set(f.language, g);
  }
  const total = [...by.values()].reduce((n, g) => n + g.lines, 0) || 1;
  return [...by.entries()]
    .map(([language, g]) => ({ language, files: g.files, lines: g.lines, share: Math.round((g.lines / total) * 1000) / 10 }))
    .sort((a, b) => b.lines - a.lines || (a.language < b.language ? -1 : 1));
}

// ------------------------------------------------------------ package.json

function fromPackageJson(path: string, content: string, exists: Set<string>) {
  const tech: Technology[] = [];
  const entries: EntryPoint[] = [];
  let otherDev = 0;
  let entryTotal = 0;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return { tech, entries, otherDev, entryTotal };
  }
  const line = (key: string, after = 0) => lineOf(content, `"${key}"`, after);
  const section = (name: string) => (typeof json[name] === "object" && json[name] !== null ? (json[name] as Record<string, unknown>) : {});

  const engines = section("engines");
  for (const [k, v] of Object.entries(engines)) {
    if (typeof v !== "string") continue;
    const name = k === "node" ? "Node.js" : k === "bun" ? "Bun" : k === "deno" ? "Deno" : k;
    tech.push({ name, version: v, category: "runtime", source: { path, line: line(k, line("engines")) } });
  }
  for (const [k, v] of Object.entries(section("dependencies"))) tech.push({ name: k, version: typeof v === "string" ? v : null, category: "library", source: { path, line: line(k, line("dependencies")) } });
  for (const [k, v] of Object.entries(section("peerDependencies"))) tech.push({ name: k, version: typeof v === "string" ? v : null, category: "framework", source: { path, line: line(k, line("peerDependencies")) } });
  const devStart = line("devDependencies");
  for (const [k, v] of Object.entries(section("devDependencies"))) {
    const known = KNOWN_TOOLS[k];
    if (known) tech.push({ name: known.name, version: typeof v === "string" ? v : null, category: known.category, source: { path, line: line(k, devStart) } });
    else otherDev++;
  }

  const add = (kind: EntryPoint["kind"], label: string, declared: string, key: string, after = 0) => {
    const resolved = resolveEntry(declared, exists);
    // "types" and "typings" (or main/exports) naming the same file: one entry.
    if (entries.some((e) => e.kind === kind && e.declared.replace(/^\.\//, "") === declared.replace(/^\.\//, ""))) return;
    entryTotal++;
    entries.push({ kind, label, declared, path: resolved.path, inferred: resolved.inferred, source: { path, line: line(key, after) } });
  };
  for (const key of ["main", "module", "browser"] as const) if (typeof json[key] === "string") add(key, key, json[key] as string, key);
  for (const key of ["types", "typings"]) if (typeof json[key] === "string") add("types", key, json[key] as string, key);
  if (typeof json.bin === "string") add("bin", `bin ${String(json.name ?? "")}`.trim(), json.bin, "bin");
  else for (const [k, v] of Object.entries(section("bin"))) if (typeof v === "string") add("bin", `bin ${k}`, v, k, line("bin"));
  const exp = json.exports;
  const expStart = line("exports");
  if (typeof exp === "string") add("exports", "exports .", exp, "exports");
  else if (exp && typeof exp === "object") {
    const keys = Object.keys(exp as object);
    const subpaths = keys.some((k) => k.startsWith(".")) ? keys.filter((k) => k.startsWith(".") && !k.includes("package.json")) : ["."];
    // "." first, then the rest in manifest order.
    subpaths.sort((a, b) => (a === "." ? -1 : b === "." ? 1 : 0));
    for (const sub of subpaths) {
      const target = keys.some((k) => k.startsWith(".")) ? (exp as Record<string, unknown>)[sub] : exp;
      const value = pickCondition(target);
      if (value) add("exports", `exports ${sub}`, value, sub === "." && !keys.includes(".") ? "exports" : sub, expStart);
    }
  }
  return { tech, entries, otherDev, entryTotal };
}

/** Node export conditions: prefer source-like ones. */
function pickCondition(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(pickCondition).find((x) => x) ?? null;
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  for (const k of ["source", "import", "default", "require", "node", "browser", "types"]) {
    const r = k in o ? pickCondition(o[k]) : null;
    if (r) return r;
  }
  for (const val of Object.values(o)) {
    const r = pickCondition(val);
    if (r) return r;
  }
  return null;
}

/**
 * The declared file, or the source it is built from: dist/x.js, build/x.js,
 * lib/x.cjs -> src/x.ts|tsx|js|mjs (and index files). null when nothing exists.
 */
export function resolveEntry(declared: string, exists: Set<string>): { path: string | null; inferred: boolean } {
  const clean = declared.replace(/^\.\//, "").replace(/\*.*/, "");
  if (exists.has(clean)) return { path: clean, inferred: false };
  const m = /^(?:dist|build|lib|out)\/(?:(?:cjs|esm|es|types|node|browser)\/)?(.*?)(?:\.d)?\.(?:[cm]?js|[cm]?ts)$/.exec(clean);
  if (!m) return { path: null, inferred: false };
  for (const base of [`src/${m[1]}`, `lib/${m[1]}`, m[1]!]) {
    for (const ext of [".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs"]) if (exists.has(base + ext)) return { path: base + ext, inferred: true };
  }
  return { path: null, inferred: false };
}

// ------------------------------------------------------------ pyproject.toml

export interface TomlValue {
  value: string | string[];
  line: number;
}

/**
 * Minimal TOML reader for manifests: [tables], key = "string" | 'string' |
 * number/bool (as text) | [arrays of strings, multi-line]. Inline tables are
 * kept as raw text. Comments and [[array tables]] are skipped.
 */
export function parseToml(content: string): Map<string, Map<string, TomlValue>> {
  const out = new Map<string, Map<string, TomlValue>>();
  let table = "";
  out.set(table, new Map());
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = stripComment(lines[i]!).trim();
    if (!raw) continue;
    const t = /^\[([^[\]]+)\]$/.exec(raw);
    if (t) {
      table = t[1]!.trim().replace(/["']/g, "");
      if (!out.has(table)) out.set(table, new Map());
      continue;
    }
    if (raw.startsWith("[[")) {
      table = `[[${raw.replace(/[[\]]/g, "").trim()}]]`;
      if (!out.has(table)) out.set(table, new Map());
      continue;
    }
    const kv = /^("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(raw);
    if (!kv) continue;
    const key = kv[1]!.replace(/^["']|["']$/g, "");
    let rest = kv[2]!;
    const start = i + 1;
    if (rest.startsWith("[")) {
      let depth = bracketDepth(rest);
      while (depth > 0 && i + 1 < lines.length) {
        i++;
        const more = stripComment(lines[i]!);
        rest += `\n${more}`;
        depth += bracketDepth(more);
      }
      const items = [...rest.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? "");
      out.get(table)!.set(key, { value: items, line: start });
    } else if (rest.startsWith('"""') || rest.startsWith("'''")) {
      const q = rest.slice(0, 3);
      let text = rest.slice(3);
      while (!text.includes(q) && i + 1 < lines.length) text += `\n${lines[++i]}`;
      out.get(table)!.set(key, { value: text.slice(0, text.indexOf(q)), line: start });
    } else {
      const s = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(rest);
      out.get(table)!.set(key, { value: s ? (s[1] ?? s[2] ?? "") : rest.trim(), line: start });
    }
  }
  return out;
}

function stripComment(line: string): string {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === "\\" && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
}

function bracketDepth(s: string): number {
  let d = 0;
  let q: string | null = null;
  for (const c of s) {
    if (q) {
      if (c === q) q = null;
    } else if (c === '"' || c === "'") q = c;
    else if (c === "[") d++;
    else if (c === "]") d--;
  }
  return d;
}

const PY_REQ = /^\s*([A-Za-z0-9_.-]+)\s*(\[[^\]]*\])?\s*(.*)$/;

function fromPyproject(path: string, content: string, exists: Set<string>) {
  const toml = parseToml(content);
  const tech: Technology[] = [];
  const entries: EntryPoint[] = [];
  const project = toml.get("project") ?? new Map<string, TomlValue>();
  const rp = project.get("requires-python");
  tech.push({ name: "Python", version: typeof rp?.value === "string" ? rp.value : null, category: "language", source: { path, line: rp?.line ?? 1 } });
  const deps = project.get("dependencies");
  if (deps && Array.isArray(deps.value)) {
    const lines = content.split("\n");
    for (const d of deps.value) {
      const m = PY_REQ.exec(d);
      if (!m) continue;
      const at = lines.findIndex((l, i) => i >= deps.line - 1 && l.includes(m[1]!));
      tech.push({ name: m[1]!, version: m[3]?.replace(/;.*/, "").trim() || null, category: "library", source: { path, line: at >= 0 ? at + 1 : deps.line } });
    }
  }
  const backend = toml.get("build-system")?.get("build-backend");
  if (backend && typeof backend.value === "string") {
    const known = KNOWN_TOOLS[backend.value];
    tech.push({ name: known?.name ?? backend.value, version: null, category: "build", source: { path, line: backend.line } });
  }
  const contentLines = content.split("\n");
  for (const table of toml.keys()) {
    // [tool.pytest.ini_options] counts for pytest too.
    const m = /^tool\.([A-Za-z0-9_-]+)/.exec(table);
    if (!m) continue;
    const known = KNOWN_TOOLS[m[1]!];
    if (!known || tech.some((t) => t.name === known.name)) continue;
    const at = contentLines.findIndex((l) => l.trim().replace(/\s+/g, "") === `[${table}]`);
    tech.push({ name: known.name, version: null, category: known.category, source: { path, line: at + 1 } });
  }
  for (const [name, v] of toml.get("project.scripts") ?? []) {
    if (typeof v.value !== "string") continue;
    const mod = v.value.split(":")[0]!.trim();
    entries.push({ kind: "script", label: `${name} (console script)`, declared: v.value, path: pythonModulePath(mod, exists), inferred: false, source: { path, line: v.line } });
  }
  return { tech, entries };
}

function pythonModulePath(mod: string, exists: Set<string>): string | null {
  const base = mod.replaceAll(".", "/");
  for (const p of [`${base}.py`, `${base}/__init__.py`, `src/${base}.py`, `src/${base}/__init__.py`]) if (exists.has(p)) return p;
  return null;
}

function fromSetupCfg(path: string, content: string, exists: Set<string>): EntryPoint[] {
  const out: EntryPoint[] = [];
  const lines = content.split("\n");
  let section = "";
  let inConsole = false;
  lines.forEach((raw, i) => {
    const sec = /^\[(.+)\]\s*$/.exec(raw.trim());
    if (sec) {
      section = sec[1]!;
      inConsole = false;
      return;
    }
    if (section !== "options.entry_points") return;
    if (/^console_scripts\s*=/.test(raw.trim())) {
      inConsole = true;
      return;
    }
    if (inConsole && /^\s+\S/.test(raw)) {
      const m = /^\s*([^=\s]+)\s*=\s*([\w.]+):/.exec(raw);
      if (m) out.push({ kind: "script", label: `${m[1]} (console script)`, declared: raw.trim().split("=")[1]!.trim(), path: pythonModulePath(m[2]!, exists), inferred: false, source: { path, line: i + 1 } });
    } else if (/^\S/.test(raw)) inConsole = false;
  });
  return out;
}

// ------------------------------------------------------------ license

const SPDX = /^[A-Za-z0-9.+-]+(?:\s+(?:OR|AND|WITH)\s+[A-Za-z0-9.+-]+)*$/;

/** Well-known license texts (first match wins). */
const LICENSE_TEXTS: { spdx: string; test: (t: string) => boolean }[] = [
  { spdx: "Apache-2.0", test: (t) => /Apache License/i.test(t) && /Version 2\.0/i.test(t) },
  { spdx: "MIT", test: (t) => /^\s*MIT License/im.test(t) || /Permission is hereby granted, free of charge/i.test(t) },
  { spdx: "BSD-3-Clause", test: (t) => /Redistribution and use in source and binary forms/i.test(t) && /Neither the name/i.test(t) },
  { spdx: "BSD-2-Clause", test: (t) => /Redistribution and use in source and binary forms/i.test(t) },
  { spdx: "ISC", test: (t) => /Permission to use, copy, modify, and\/or distribute this software/i.test(t) },
  { spdx: "MPL-2.0", test: (t) => /Mozilla Public License,? Version 2\.0/i.test(t) },
  { spdx: "GPL-3.0", test: (t) => /GNU GENERAL PUBLIC LICENSE/i.test(t) && /Version 3/i.test(t) },
  { spdx: "GPL-2.0", test: (t) => /GNU GENERAL PUBLIC LICENSE/i.test(t) && /Version 2/i.test(t) },
];

export function detectLicense(files: FactFile[]): RepoFacts["license"] {
  const root = (name: string) => files.find((f) => f.path === name && f.content);
  const pkg = root("package.json");
  if (pkg) {
    try {
      const v = (JSON.parse(pkg.content!) as { license?: unknown }).license;
      if (typeof v === "string" && SPDX.test(v.trim()) && v.trim().toUpperCase() !== "UNLICENSED") return { spdx: v.trim(), source: { path: pkg.path, line: lineOf(pkg.content!, '"license"') } };
    } catch {
      // broken JSON: try the other sources
    }
  }
  const py = root("pyproject.toml");
  if (py) {
    const v = parseToml(py.content!).get("project")?.get("license");
    if (v && typeof v.value === "string" && SPDX.test(v.value.trim())) return { spdx: v.value.trim(), source: { path: py.path, line: v.line } };
  }
  const file = files.find((f) => /^(licen[cs]e|copying)(\.(md|txt|rst))?$/i.test(f.path) && f.content);
  if (file) {
    const hit = LICENSE_TEXTS.find((l) => l.test(file.content!));
    if (hit) return { spdx: hit.spdx, source: { path: file.path, line: 1 } };
  }
  return null;
}

// ------------------------------------------------------------ helpers

/** 1-based line of the first occurrence of `needle` at or after line `after` (1-based); 1 if missing. */
export function lineOf(content: string, needle: string, after = 0): number {
  const lines = content.split("\n");
  for (let i = Math.max(0, after - 1); i < lines.length; i++) if (lines[i]!.includes(needle)) return i + 1;
  for (let i = 0; i < lines.length; i++) if (lines[i]!.includes(needle)) return i + 1;
  return 1;
}

function dedupeTech(list: Technology[]): Technology[] {
  const seen = new Set<string>();
  return list.filter((t) => {
    const k = `${t.name.toLowerCase()}|${t.category}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
