import type { ImportRef } from "./chunker";

/**
 * Resolves import specifiers to files of the same snapshot.
 *
 * Resolution only looks at the in-memory set of indexed paths (never the local
 * disk), with exact, case-sensitive matching. So the answer is identical on
 * Windows and Linux and matches how the code resolves on a case-sensitive host.
 */

export type Resolution =
  | { kind: "local"; targets: string[] }
  | { kind: "external"; packageName: string }
  | { kind: "unresolved" };

const TS_EXTENSIONS = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];
const JS_TO_TS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

interface PathMapping {
  /** Directory of the tsconfig (repo-relative, "" for root). */
  configDir: string;
  baseUrl: string | null;
  paths: [pattern: string, targets: string[]][];
}

export class ImportResolver {
  private readonly files: Set<string>;
  private readonly tsConfigs = new Map<string, PathMapping>();
  private readonly pythonRoots: string[];

  constructor(paths: Iterable<string>, readFile: (path: string) => string | undefined) {
    this.files = new Set(paths);
    for (const p of this.files) {
      const name = p.split("/").at(-1);
      if (name === "tsconfig.json" || name === "jsconfig.json") {
        const mapping = loadTsConfig(p, readFile, this.files);
        if (mapping) this.tsConfigs.set(mapping.configDir, mapping);
      }
    }
    this.pythonRoots = findPythonRoots(this.files);
  }

  resolve(fromPath: string, ref: ImportRef): Resolution {
    return ref.kind === "python" ? this.resolvePython(fromPath, ref) : this.resolveJs(fromPath, ref.specifier);
  }

  // ---------- TypeScript / JavaScript ----------

  private resolveJs(fromPath: string, spec: string): Resolution {
    if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
      const joined = joinPath(dirname(fromPath), spec);
      if (joined === null) return { kind: "unresolved" };
      const hit = this.tryJsFile(joined);
      return hit ? { kind: "local", targets: [hit] } : { kind: "unresolved" };
    }
    if (spec.startsWith("/")) return { kind: "unresolved" };

    const mapping = this.nearestTsConfig(fromPath);
    if (mapping) {
      let matchedAlias = false;
      for (const [pattern, targets] of mapping.paths) {
        const captured = matchPattern(pattern, spec);
        if (captured === null) continue;
        matchedAlias = true;
        for (const target of targets) {
          const base = joinPath(mapping.baseUrl ?? mapping.configDir, target.replace("*", captured));
          const hit = base === null ? null : this.tryJsFile(base);
          if (hit) return { kind: "local", targets: [hit] };
        }
      }
      if (matchedAlias) return { kind: "unresolved" };
      if (mapping.baseUrl !== null) {
        const base = joinPath(mapping.baseUrl, spec);
        const hit = base === null ? null : this.tryJsFile(base);
        if (hit) return { kind: "local", targets: [hit] };
      }
    }
    if (spec.startsWith("node:")) return { kind: "external", packageName: spec };
    const parts = spec.split("/");
    const packageName = spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? spec);
    return { kind: "external", packageName };
  }

  private tryJsFile(base: string): string | null {
    const candidates: string[] = [base];
    const ext = TS_EXTENSIONS.find((e) => base.endsWith(e) && e !== ".d.ts");
    if (ext && JS_TO_TS[ext]) for (const alt of JS_TO_TS[ext]) candidates.push(base.slice(0, -ext.length) + alt);
    for (const e of TS_EXTENSIONS) candidates.push(base + e);
    for (const e of TS_EXTENSIONS) candidates.push(`${base}/index${e}`);
    return candidates.find((c) => this.files.has(c)) ?? null;
  }

  private nearestTsConfig(fromPath: string): PathMapping | undefined {
    let dir = dirname(fromPath);
    for (;;) {
      const m = this.tsConfigs.get(dir);
      if (m) return m;
      if (dir === "") return undefined;
      dir = dirname(dir);
    }
  }

  // ---------- Python ----------

  private resolvePython(fromPath: string, ref: ImportRef): Resolution {
    const spec = ref.specifier;
    const names = ref.names ?? [];
    const dots = /^\.+/.exec(spec)?.[0].length ?? 0;
    const moduleParts = spec.slice(dots).split(".").filter(Boolean);

    if (dots > 0) {
      let pkg = dirname(fromPath);
      for (let i = 1; i < dots; i++) {
        if (pkg === "") return { kind: "unresolved" };
        pkg = dirname(pkg);
      }
      const targets = this.pythonTargets(pkg, moduleParts, names);
      return targets.length ? { kind: "local", targets } : { kind: "unresolved" };
    }

    const top = moduleParts[0];
    if (!top) return { kind: "unresolved" };
    for (const root of this.pythonRoots) {
      const isLocalPackage = this.files.has(`${root}${top}/__init__.py`) || this.files.has(`${root}${top}.py`) || this.hasDir(`${root}${top}/`);
      if (!isLocalPackage) continue;
      const targets = this.pythonTargets(root.replace(/\/$/, ""), moduleParts, names);
      return targets.length ? { kind: "local", targets } : { kind: "unresolved" };
    }
    return { kind: "external", packageName: top };
  }

  private pythonTargets(baseDir: string, moduleParts: string[], names: string[]): string[] {
    const join = (...parts: string[]) => [baseDir, ...parts].filter(Boolean).join("/");
    const moduleFile = (parts: string[]) => {
      const p = join(...parts);
      if (parts.length && this.files.has(`${p}.py`)) return `${p}.py`;
      if (this.files.has(`${p}/__init__.py`.replace(/^\//, ""))) return `${p}/__init__.py`.replace(/^\//, "");
      return null;
    };
    const out = new Set<string>();
    // `from pkg import sub` may import a submodule; prefer it when it exists.
    let anySub = false;
    for (const n of names) {
      const sub = moduleFile([...moduleParts, ...n.split(".")]);
      if (sub) {
        out.add(sub);
        anySub = true;
      }
    }
    if (!anySub || names.length === 0 || out.size < names.length) {
      const mod = moduleFile(moduleParts);
      if (mod) out.add(mod);
    }
    return [...out];
  }

  private dirCache = new Map<string, boolean>();
  private hasDir(prefix: string): boolean {
    let v = this.dirCache.get(prefix);
    if (v === undefined) {
      v = false;
      for (const f of this.files) {
        if (f.startsWith(prefix) && f.endsWith(".py")) {
          v = true;
          break;
        }
      }
      this.dirCache.set(prefix, v);
    }
    return v;
  }
}

// ---------- helpers ----------

export function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  return i === -1 ? "" : p.slice(0, i);
}

/** POSIX join + normalize; null if the result escapes the repository root. */
export function joinPath(base: string, rel: string): string | null {
  const out = base === "" ? [] : base.split("/");
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

function matchPattern(pattern: string, spec: string): string | null {
  const star = pattern.indexOf("*");
  if (star === -1) return pattern === spec ? "" : null;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  if (spec.startsWith(prefix) && spec.endsWith(suffix) && spec.length >= prefix.length + suffix.length) {
    return spec.slice(prefix.length, spec.length - suffix.length);
  }
  return null;
}

/** Parses tsconfig/jsconfig (JSONC) and follows one relative `extends` chain inside the repo. */
function loadTsConfig(path: string, readFile: (p: string) => string | undefined, files: Set<string>, depth = 0): PathMapping | null {
  const raw = readFile(path);
  if (raw === undefined || depth > 3) return null;
  const json = parseJsonc(raw);
  if (!json || typeof json !== "object") return null;
  const configDir = dirname(path);
  const compilerOptions = ((json as Record<string, unknown>).compilerOptions ?? {}) as Record<string, unknown>;

  let inherited: PathMapping | null = null;
  const ext = (json as Record<string, unknown>).extends;
  if (typeof ext === "string" && ext.startsWith(".")) {
    const target = joinPath(configDir, ext.endsWith(".json") ? ext : `${ext}.json`);
    if (target && files.has(target)) inherited = loadTsConfig(target, readFile, files, depth + 1);
  }

  const baseUrl = typeof compilerOptions.baseUrl === "string" ? joinPath(configDir, compilerOptions.baseUrl) : (inherited?.baseUrl ?? null);
  const rawPaths = compilerOptions.paths;
  let paths: PathMapping["paths"] = inherited?.paths ?? [];
  if (rawPaths && typeof rawPaths === "object") {
    paths = Object.entries(rawPaths as Record<string, unknown>)
      .filter((e): e is [string, string[]] => Array.isArray(e[1]))
      .map(([k, v]) => [k, v.filter((t): t is string => typeof t === "string")]);
  }
  if (!baseUrl && paths.length === 0) return null;
  // Without baseUrl, `paths` are relative to the tsconfig directory (TS >= 4.1).
  return { configDir, baseUrl, paths };
}

export function parseJsonc(text: string): unknown {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += next ?? "";
        i++;
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  try {
    return JSON.parse(out.replace(/,\s*([}\]])/g, "$1"));
  } catch {
    return null;
  }
}

/** Directories that act as import roots: the repo root, src/, lib/, and parents of top-level packages. */
function findPythonRoots(files: Set<string>): string[] {
  const roots = new Set<string>(["", "src/", "lib/"]);
  for (const f of files) {
    if (!f.endsWith("/__init__.py")) continue;
    const pkgDir = dirname(f);
    // Walk up while the parent is also a package; its parent is a root.
    let top = pkgDir;
    while (files.has(`${dirname(top)}/__init__.py`)) top = dirname(top);
    const parent = dirname(top);
    roots.add(parent === "" ? "" : `${parent}/`);
  }
  return [...roots].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
}
