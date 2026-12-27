/**
 * Deterministic folder grouping (plan §9.4 rule 2). Pure: same input, same
 * modules, on every OS. Stage 2 uses it as-is (no LLM); Stage 4 lets an LLM
 * rename modules and propose small moves on top of this result.
 */

export const GROUPING_LIMITS = { min: 5, max: 15, dominantShare: 0.35 } as const;

export interface ModuleDraft {
  slug: string;
  /** Folder label shown in the UI, identical in both languages except special groups. */
  name: { tr: string; en: string };
  pathPatterns: string[];
  files: string[];
  /** "tests": the test-files module; "other": the merge bucket for unconnected small folders. */
  kind: "code" | "tests" | "other";
}

const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e", "testing"]);
const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(test_[^/]*\.py|[^/]*_test\.py|conftest\.py)$/;

export function isTestPath(path: string): boolean {
  return TEST_FILE.test(path) || path.split("/").slice(0, -1).some((d) => TEST_DIRS.has(d));
}

interface Candidate {
  key: string; // folder path, or special key
  label: { tr: string; en: string };
  patterns: string[];
  files: string[];
  splittableDir: string | null;
}

export function groupByFolders(codeFiles: string[], edges: [from: string, to: string][]): ModuleDraft[] {
  const files = [...new Set(codeFiles)].sort(cmp);
  const tests = files.filter(isTestPath);
  const main = files.filter((f) => !isTestPath(f));

  const root = sourceRoot(main);
  let candidates = folderCandidates(main, root);
  if (tests.length) candidates.push({ key: "~tests", label: { tr: "Testler", en: "Tests" }, patterns: ["(test files)"], files: tests, splittableDir: null });

  const moduleOf = () => {
    const m = new Map<string, string>();
    for (const c of candidates) for (const f of c.files) m.set(f, c.key);
    return m;
  };

  // Too many: merge the smallest candidate into the one it is most connected to.
  const mergeDown = () => {
    while (candidates.filter((c) => c.key !== "~tests").length > GROUPING_LIMITS.max) {
      const owner = moduleOf();
      const mergeable = candidates.filter((c) => c.key !== "~tests" && c.key !== "~other").sort((a, b) => a.files.length - b.files.length || cmp(a.key, b.key));
      const smallest = mergeable[0];
      if (!smallest) break;
      const links = new Map<string, number>();
      for (const [a, b] of edges) {
        const ma = owner.get(a);
        const mb = owner.get(b);
        if (!ma || !mb || ma === mb) continue;
        if (ma === smallest.key && mb !== "~tests") links.set(mb, (links.get(mb) ?? 0) + 1);
        if (mb === smallest.key && ma !== "~tests") links.set(ma, (links.get(ma) ?? 0) + 1);
      }
      const best = [...links.entries()].sort((x, y) => y[1] - x[1] || cmp(x[0], y[0]))[0]?.[0];
      let target = candidates.find((c) => c.key === best);
      if (!target) {
        target = candidates.find((c) => c.key === "~other");
        if (!target) {
          target = { key: "~other", label: { tr: "Diğer", en: "Other" }, patterns: [], files: [], splittableDir: null };
          candidates.push(target);
        }
      }
      target.files.push(...smallest.files);
      target.patterns.push(...smallest.patterns);
      target.splittableDir = null;
      candidates = candidates.filter((c) => c !== smallest);
    }
  };

  mergeDown();
  // Too few: split the largest folder into its sub-folders.
  while (candidates.filter((c) => c.key !== "~tests").length < GROUPING_LIMITS.min) {
    const largest = candidates.filter((c) => c.splittableDir !== null).sort((a, b) => b.files.length - a.files.length || cmp(a.key, b.key))[0];
    if (!largest) break;
    const parts = folderCandidates(largest.files, largest.splittableDir!);
    if (parts.length <= 1) {
      largest.splittableDir = null;
      continue;
    }
    candidates = candidates.filter((c) => c !== largest).concat(parts);
  }

  // One folder dominating the code (e.g. hono's src/) says little about the
  // architecture: split it, then merge back down to the maximum.
  const nonTestTotal = main.length;
  for (;;) {
    const dominant = candidates.find((c) => c.key !== "~tests" && c.splittableDir !== null && c.files.length > nonTestTotal * GROUPING_LIMITS.dominantShare);
    if (!dominant) break;
    const parts = folderCandidates(dominant.files, dominant.splittableDir!);
    if (parts.length <= 1) {
      dominant.splittableDir = null;
      continue;
    }
    candidates = candidates.filter((c) => c !== dominant).concat(parts);
  }
  mergeDown();

  const used = new Set<string>();
  return candidates
    .filter((c) => c.files.length > 0)
    .sort((a, b) => cmp(a.key, b.key))
    .map((c) => {
      let slug = slugify(c.key);
      for (let n = 2; used.has(slug); n++) slug = `${slugify(c.key)}-${n}`;
      used.add(slug);
      const kind = c.key === "~tests" ? "tests" : c.key === "~other" ? "other" : "code";
      return { slug, name: c.label, pathPatterns: [...new Set(c.patterns)].sort(cmp), files: [...c.files].sort(cmp), kind };
    });
}

/** Descends while one sub-folder holds >= 70% of the code (e.g. src/, lib/, the package dir). */
export function sourceRoot(files: string[]): string {
  let root = "";
  for (let depth = 0; depth < 3; depth++) {
    const under = files.filter((f) => root === "" || f.startsWith(`${root}/`));
    const counts = new Map<string, number>();
    for (const f of under) {
      const rest = root === "" ? f : f.slice(root.length + 1);
      const slash = rest.indexOf("/");
      if (slash !== -1) counts.set(rest.slice(0, slash), (counts.get(rest.slice(0, slash)) ?? 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0];
    if (!top || top[1] < under.length * 0.7) break;
    root = root === "" ? top[0] : `${root}/${top[0]}`;
  }
  return root;
}

/** One candidate per first-level folder under `dir` (+ one for loose files); files outside `dir` group by their top folder. */
function folderCandidates(files: string[], dir: string): Candidate[] {
  const groups = new Map<string, string[]>();
  for (const f of files) {
    let key: string;
    if (dir === "" || f.startsWith(`${dir}/`)) {
      const rest = dir === "" ? f : f.slice(dir.length + 1);
      const slash = rest.indexOf("/");
      key = slash === -1 ? `${dir}#root` : dir === "" ? rest.slice(0, slash) : `${dir}/${rest.slice(0, slash)}`;
    } else {
      const slash = f.indexOf("/");
      key = slash === -1 ? "#root" : f.slice(0, slash);
    }
    const list = groups.get(key) ?? [];
    list.push(f);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([key, list]) => {
    if (key.endsWith("#root")) {
      const base = key.slice(0, -"#root".length);
      const label = base === "" ? { tr: "(kök)", en: "(root)" } : { tr: `${base} (kök)`, en: `${base} (root)` };
      return { key, label, patterns: [base === "" ? "*" : `${base}/*`], files: list, splittableDir: null };
    }
    return { key, label: { tr: key, en: key }, patterns: [`${key}/**`], files: list, splittableDir: key };
  });
}

function slugify(key: string): string {
  const s = key.replace(/^~/, "").replace(/#root$/, "-root").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  return s || "root";
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
