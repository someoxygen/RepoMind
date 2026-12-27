import { describe, expect, it } from "vitest";
import type { ArchitectureResponse } from "@/contracts/architecture";
import { LABEL_HEIGHT, LABEL_WIDTH, MAX_DEFAULT_EDGES, NODE_HEIGHT, NODE_WIDTH, connections, defaultThreshold, edgeKey, layoutGraph, parseEdgeKey, routePath, visibleGraph } from "@/app/[locale]/snapshots/[id]/architecture-view";

const mod = (slug: string, kind: "code" | "tests" | "other" = "code") => ({ slug, name: { tr: slug, en: slug }, description: null, kind, origin: "folder" as const, pathPatterns: [`${slug}/**`], files: [`${slug}/a.ts`] });
const edge = (from: string, to: string, count: number) => ({ from, to, count, runtime: count, typeOnly: 0, inCycle: false, mutual: false });

const data: ArchitectureResponse = {
  modules: [mod("a"), mod("b"), mod("c"), mod("tests", "tests")],
  edges: [edge("a", "b", 10), edge("b", "c", 1), edge("c", "a", 2), edge("tests", "a", 5)],
  cycles: [["a", "b", "c"]],
  internalImports: 0,
  unassignedFiles: 0,
};

describe("visibleGraph", () => {
  it("hides tests and edges under the threshold, and counts both", () => {
    const g = visibleGraph(data, { showTests: false, minImports: 2, selected: null });
    expect(g.modules.map((m) => m.slug)).toEqual(["a", "b", "c"]);
    expect(g.edges.map((e) => edgeKey(e.from, e.to))).toEqual(["a>b", "c>a"]);
    expect([g.hiddenByTests, g.hiddenByThreshold]).toEqual([1, 1]);
  });

  it("always shows the selected module's edges", () => {
    const g = visibleGraph(data, { showTests: false, minImports: 5, selected: "b" });
    expect(g.edges.map((e) => edgeKey(e.from, e.to))).toEqual(["a>b", "b>c"]);
  });

  it("picks the smallest threshold that keeps the diagram readable", () => {
    expect(defaultThreshold(data, false)).toBe(1);
    const many: ArchitectureResponse = { ...data, modules: Array.from({ length: 12 }, (_, i) => mod(`m${i}`)), edges: [] };
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) if (i !== j) many.edges.push(edge(`m${i}`, `m${j}`, (i + j) % 7 === 0 ? 20 : 1));
    const t = defaultThreshold(many, false);
    expect(t).toBeGreaterThan(1);
    expect(visibleGraph(many, { showTests: false, minImports: t, selected: null }).edges.length).toBeLessThanOrEqual(MAX_DEFAULT_EDGES);
  });
});

describe("layoutGraph", () => {
  it("places connected modules without overlap and loose modules below them", () => {
    const pos = layoutGraph([{ slug: "a" }, { slug: "b" }, { slug: "c" }, { slug: "lonely" }], [edge("a", "b", 3), edge("b", "c", 1)]).nodes;
    const boxes = [...pos.entries()];
    for (const [i, [, p]] of boxes.entries())
      for (const [, q] of boxes.slice(i + 1)) expect(Math.abs(p.x - q.x) >= NODE_WIDTH || Math.abs(p.y - q.y) >= NODE_HEIGHT).toBe(true);
    const maxConnectedY = Math.max(...["a", "b", "c"].map((s) => pos.get(s)!.y));
    expect(pos.get("lonely")!.y).toBeGreaterThan(maxConnectedY);
    // Left to right: a before b before c.
    expect(pos.get("a")!.x).toBeLessThan(pos.get("b")!.x);
    expect(pos.get("b")!.x).toBeLessThan(pos.get("c")!.x);
  });

  it("edge labels never overlap a module, also in a dense graph with mutual edges", () => {
    // 15 modules, 45 edges: a chain, skips, back edges (cycles) and mutual pairs.
    const mods = Array.from({ length: 15 }, (_, i) => ({ slug: `m${i}` }));
    const es: ReturnType<typeof edge>[] = [];
    for (let i = 0; i < 15; i++) for (const d of [1, 3, 7]) if (es.length < 45) es.push(edge(`m${i}`, `m${(i + d) % 15}`, 1 + ((i * d) % 40)));
    const { nodes, edges: routes } = layoutGraph(mods, es);
    expect(routes.size).toBe(es.length);
    const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const [key, r] of routes) {
      const label = { x: r.label.x - LABEL_WIDTH / 2, y: r.label.y - LABEL_HEIGHT / 2, w: LABEL_WIDTH, h: LABEL_HEIGHT };
      for (const [slug, p] of nodes) expect(overlaps(label, { x: p.x, y: p.y, w: NODE_WIDTH, h: NODE_HEIGHT }), `${key} label on ${slug}`).toBe(false);
      expect(r.points.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("draws a smooth path through the route points", () => {
    expect(routePath([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe("M0,0 L10,0");
    expect(routePath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }])).toBe("M0,0 Q10,10 15,5 L20,0");
  });
});

describe("connections and edge keys", () => {
  it("lists incoming and outgoing edges by size and the module's cycle", () => {
    const c = connections(data, "a");
    expect(c.outgoing.map((e) => e.to)).toEqual(["b"]);
    expect(c.incoming.map((e) => e.from)).toEqual(["tests", "c"]);
    expect(c.cycle).toEqual(["a", "b", "c"]);
  });

  it("parses only slug>slug", () => {
    expect(parseEdgeKey("lib-core>lib-helpers")).toEqual({ from: "lib-core", to: "lib-helpers" });
    expect(parseEdgeKey("a>b>c")).toBeNull();
    expect(parseEdgeKey("<script>")).toBeNull();
    expect(parseEdgeKey(null)).toBeNull();
  });
});
