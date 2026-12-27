import type { ModuleEdge } from "@/contracts/architecture";

/**
 * Module graph (Stage 4, plan §9.4 rule 1). Pure. A module edge is the sum of
 * the file-level import lines between two modules; every edge is traceable to
 * those lines (file_dependencies rows). Imports inside one module and imports
 * of files outside every module are counted, not drawn.
 */

export interface FileImport {
  source: string;
  target: string;
  typeOnly: boolean;
}

export interface ModuleGraph {
  edges: ModuleEdge[];
  cycles: string[][];
  internalImports: number;
  /** Imports where one side belongs to no module (e.g. a config file). */
  unassignedImports: number;
}

export function moduleGraph(imports: FileImport[], moduleOf: Map<string, string>): ModuleGraph {
  const agg = new Map<string, { from: string; to: string; count: number; runtime: number; typeOnly: number }>();
  let internal = 0;
  let unassigned = 0;
  for (const i of imports) {
    const a = moduleOf.get(i.source);
    const b = moduleOf.get(i.target);
    if (!a || !b) {
      unassigned++;
      continue;
    }
    if (a === b) {
      internal++;
      continue;
    }
    const key = `${a}\u0000${b}`;
    const e = agg.get(key) ?? { from: a, to: b, count: 0, runtime: 0, typeOnly: 0 };
    e.count++;
    if (i.typeOnly) e.typeOnly++;
    else e.runtime++;
    agg.set(key, e);
  }
  const list = [...agg.values()].sort((x, y) => cmp(x.from, y.from) || cmp(x.to, y.to));
  const cycles = stronglyConnected(
    [...new Set(list.flatMap((e) => [e.from, e.to]))].sort(cmp),
    list.filter((e) => e.runtime > 0).map((e) => [e.from, e.to] as [string, string]),
  ).filter((c) => c.length > 1);
  const cycleOf = new Map<string, number>();
  cycles.forEach((c, i) => c.forEach((m) => cycleOf.set(m, i)));
  const runtimePairs = new Set(list.filter((e) => e.runtime > 0).map((e) => `${e.from}\u0000${e.to}`));
  const edges = list.map((e) => ({
    ...e,
    inCycle: e.runtime > 0 && cycleOf.has(e.from) && cycleOf.get(e.from) === cycleOf.get(e.to),
    mutual: e.runtime > 0 && runtimePairs.has(`${e.to}\u0000${e.from}`),
  }));
  return { edges, cycles, internalImports: internal, unassignedImports: unassigned };
}

/** Tarjan's algorithm; components sorted, members sorted. Iterative (no recursion limit). */
export function stronglyConnected(nodes: string[], edges: [string, string][]): string[][] {
  const adj = new Map<string, string[]>(nodes.map((n) => [n, []]));
  for (const [a, b] of edges) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(b);
  }
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  for (const start of [...adj.keys()].sort(cmp)) {
    if (idx.has(start)) continue;
    const work: { node: string; next: number }[] = [{ node: start, next: 0 }];
    idx.set(start, index);
    low.set(start, index++);
    stack.push(start);
    onStack.add(start);
    while (work.length) {
      const top = work[work.length - 1]!;
      const nbrs = adj.get(top.node)!;
      if (top.next < nbrs.length) {
        const w = nbrs[top.next++]!;
        if (!idx.has(w)) {
          idx.set(w, index);
          low.set(w, index++);
          stack.push(w);
          onStack.add(w);
          work.push({ node: w, next: 0 });
        } else if (onStack.has(w)) low.set(top.node, Math.min(low.get(top.node)!, idx.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1]!.node;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.node)!));
      }
      if (low.get(top.node) === idx.get(top.node)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== top.node);
        out.push(comp.sort(cmp));
      }
    }
  }
  return out.sort((a, b) => cmp(a[0]!, b[0]!));
}

/**
 * 1-based lines of a Python file that sit inside an `if TYPE_CHECKING:` block
 * (also `typing.TYPE_CHECKING`, `t.TYPE_CHECKING`); such imports exist only for
 * type checkers. The block ends at the first non-blank, non-comment line that
 * is not indented deeper than the `if` (an `else:` therefore ends it too).
 */
export function pythonTypeCheckingLines(content: string): Set<number> {
  const lines = content.split("\n");
  const out = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)if\s+(?:[A-Za-z_][\w]*\.)?TYPE_CHECKING\s*:\s*(#.*)?$/.exec(lines[i]!);
    if (!m) continue;
    const indent = m[1]!.length;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]!;
      if (/^\s*(#.*)?$/.test(l)) continue;
      if (l.length - l.trimStart().length <= indent) break;
      out.add(j + 1);
    }
  }
  return out;
}

/**
 * Whether a recorded import is type-only. TS/JS: the parser marks `import type`
 * (kind "type"); `export type { X } from` is recorded as "reexport", so the
 * line text decides. `import { type A }` stays a runtime import (with
 * verbatimModuleSyntax the module is still loaded). Python: TYPE_CHECKING blocks.
 */
export function isTypeOnlyImport(kind: string, lineText: string | undefined, pythonTypeLines: Set<number> | undefined, line: number): boolean {
  if (kind === "type") return true;
  if (kind === "reexport") return /^\s*export\s+type\s/.test(lineText ?? "");
  if (kind === "python") return pythonTypeLines?.has(line) ?? false;
  return false;
}

/**
 * Last line (1-based) of the import statement that starts at `start` and
 * names `specifier`: the first line at or after `start` that contains the
 * specifier, unless another statement begins first. null = not found within
 * MAX_STATEMENT_LINES (the import cannot be traced to its lines).
 */
export const MAX_STATEMENT_LINES = 60;
export function importStatementEnd(lines: readonly string[], start: number, specifier: string): number | null {
  for (let i = start - 1; i < Math.min(lines.length, start - 1 + MAX_STATEMENT_LINES); i++) {
    const l = lines[i]!;
    if (l.includes(specifier)) return i + 1;
    if (i > start - 1 && /^\s*(import|export|from)\s/.test(l)) return null;
  }
  return null;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
