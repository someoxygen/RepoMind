import dagre from "@dagrejs/dagre";
import type { ArchitectureModule, ArchitectureResponse, ModuleEdge } from "@/contracts/architecture";

/**
 * Pure view logic for the Architecture tab (Stage 4 step 11): which modules
 * and edges are drawn, how many are hidden and why, and the dagre layout.
 * The diagram and the list view use the same filter.
 */

export const EDGE_THRESHOLDS = [1, 2, 3, 5, 10, 20] as const;
/** The default threshold keeps at most this many edges on screen. */
export const MAX_DEFAULT_EDGES = 30;

export interface ViewOptions {
  showTests: boolean;
  minImports: number;
  /** A selected module's edges are always drawn, whatever the threshold. */
  selected: string | null;
}

export interface VisibleGraph {
  modules: ArchitectureModule[];
  edges: ModuleEdge[];
  hiddenByTests: number;
  hiddenByThreshold: number;
}

export function visibleGraph(data: ArchitectureResponse, opts: ViewOptions): VisibleGraph {
  const modules = data.modules.filter((m) => opts.showTests || m.kind !== "tests");
  const shown = new Set(modules.map((m) => m.slug));
  let hiddenByTests = 0;
  let hiddenByThreshold = 0;
  const edges: ModuleEdge[] = [];
  for (const e of data.edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) {
      hiddenByTests++;
      continue;
    }
    const touchesSelected = opts.selected !== null && (e.from === opts.selected || e.to === opts.selected);
    if (e.count < opts.minImports && !touchesSelected) {
      hiddenByThreshold++;
      continue;
    }
    edges.push(e);
  }
  return { modules, edges, hiddenByTests, hiddenByThreshold };
}

/** Smallest threshold that leaves at most MAX_DEFAULT_EDGES edges between the shown modules. */
export function defaultThreshold(data: ArchitectureResponse, showTests: boolean): number {
  for (const t of EDGE_THRESHOLDS) {
    const g = visibleGraph(data, { showTests, minImports: t, selected: null });
    if (g.edges.length <= MAX_DEFAULT_EDGES) return t;
  }
  return EDGE_THRESHOLDS[EDGE_THRESHOLDS.length - 1]!;
}

export const NODE_WIDTH = 176;
export const NODE_HEIGHT = 62;

/**
 * Left-to-right dagre layout of the connected modules; modules with no drawn
 * edge go in rows below it, so they do not widen the graph. Positions are
 * top-left corners (React Flow's origin).
 */
export function layoutGraph(modules: { slug: string }[], edges: { from: string; to: string; count: number }[]): Map<string, { x: number; y: number }> {
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 16, ranksep: 52, marginx: 12, marginy: 12 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const m of modules) if (linked.has(m.slug)) g.setNode(m.slug, { width: NODE_WIDTH, height: NODE_HEIGHT });
  // dagre breaks cycles itself (greedy feedback arc set); heavier edges pull their ends closer.
  for (const e of edges) g.setEdge(e.from, e.to, { weight: Math.max(1, Math.round(Math.log2(e.count + 1))) });
  dagre.layout(g);
  const out = new Map<string, { x: number; y: number }>();
  let maxX = 0;
  let maxY = 0;
  for (const m of modules) {
    if (!linked.has(m.slug)) continue;
    const n = g.node(m.slug);
    const p = { x: (n?.x ?? 0) - NODE_WIDTH / 2, y: (n?.y ?? 0) - NODE_HEIGHT / 2 };
    out.set(m.slug, p);
    maxX = Math.max(maxX, p.x + NODE_WIDTH);
    maxY = Math.max(maxY, p.y + NODE_HEIGHT);
  }
  const loose = modules.filter((m) => !linked.has(m.slug));
  const perRow = Math.max(3, Math.floor((maxX || NODE_WIDTH * 4) / (NODE_WIDTH + 18)));
  const top = out.size ? maxY + 48 : 12;
  loose.forEach((m, i) => out.set(m.slug, { x: 12 + (i % perRow) * (NODE_WIDTH + 18), y: top + Math.floor(i / perRow) * (NODE_HEIGHT + 18) }));
  return out;
}

/** Incoming and outgoing edges of one module, largest first (all edges, not only the visible ones). */
export function connections(data: ArchitectureResponse, slug: string) {
  const by = (a: ModuleEdge, b: ModuleEdge) => b.count - a.count || (a.from + a.to < b.from + b.to ? -1 : 1);
  return {
    outgoing: data.edges.filter((e) => e.from === slug).sort(by),
    incoming: data.edges.filter((e) => e.to === slug).sort(by),
    cycle: data.cycles.find((c) => c.includes(slug)) ?? null,
  };
}

/** URL value for a selected edge: "from>to" (slugs never contain ">"). */
export const edgeKey = (from: string, to: string) => `${from}>${to}`;
export function parseEdgeKey(v: string | null): { from: string; to: string } | null {
  const m = /^([a-z0-9][a-z0-9-]*)>([a-z0-9][a-z0-9-]*)$/.exec(v ?? "");
  return m ? { from: m[1]!, to: m[2]! } : null;
}
