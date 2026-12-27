"use client";

import "@xyflow/react/dist/base.css";
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow, type Viewport } from "@xyflow/react";
import { useTranslations } from "next-intl";
import { memo, useEffect, useMemo, useRef } from "react";
import type { ArchitectureModule, ModuleEdge } from "@/contracts/architecture";
import { LABEL_HEIGHT, NODE_HEIGHT, NODE_WIDTH, edgeKey, layoutGraph, routePath } from "./architecture-view";

type ModuleNodeData = { name: string; slug: string; files: number; state: "selected" | "near" | "dim" | "normal"; inCycle: boolean; filesLabel: string };
type ModuleNode = Node<ModuleNodeData, "module">;

const ModuleNodeView = memo(function ModuleNodeView({ data }: NodeProps<ModuleNode>) {
  const ring = data.state === "selected" ? "border-accent ring-2 ring-accent" : data.state === "near" ? "border-accent" : "border-border";
  return (
    <div
      className={`flex h-full w-full flex-col justify-center gap-0.5 rounded-md border bg-surface px-2.5 py-1 text-left shadow-sm transition-opacity ${ring} ${data.state === "dim" ? "opacity-30" : ""}`}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      data-testid="graph-node"
      data-slug={data.slug}
      data-state={data.state}
    >
      <Handle type="target" position={Position.Left} className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" isConnectable={false} />
      <span className="line-clamp-2 text-[13px] font-semibold leading-tight text-text" title={data.name}>
        {data.name}
      </span>
      <span className="truncate font-mono text-[11px] text-muted" dir="ltr">
        {data.slug} · {data.filesLabel}
        {data.inCycle ? " ⟲" : ""}
      </span>
      <Handle type="source" position={Position.Right} className="!h-1 !w-1 !min-w-0 !border-0 !bg-transparent" isConnectable={false} />
    </div>
  );
});

const nodeTypes = { module: ModuleNodeView };

type RoutedEdgeData = { points: { x: number; y: number }[]; labelAt: { x: number; y: number }; text: string; active: boolean; showLabel: boolean };
type RoutedEdge = Edge<RoutedEdgeData, "routed">;

/**
 * Drawn along dagre's route; the label sits in the box dagre reserved for it,
 * so it never covers a module. Labels of dimmed edges are not drawn.
 */
const RoutedEdgeView = memo(function RoutedEdgeView({ id, data, style, markerEnd, sourceX, sourceY, targetX, targetY }: EdgeProps<RoutedEdge>) {
  const points = data?.points?.length ? data.points : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }];
  return (
    <>
      <BaseEdge id={id} path={routePath(points)} style={style} markerEnd={markerEnd} interactionWidth={14} />
      {data?.showLabel ? (
        <EdgeLabelRenderer>
          <div
            className={`nodrag nopan pointer-events-none absolute rounded px-1 font-mono text-[11px] leading-[${LABEL_HEIGHT - 2}px] ${data.active ? "bg-accent text-accent-contrast" : "bg-surface text-text"}`}
            style={{ transform: `translate(-50%, -50%) translate(${data.labelAt.x}px, ${data.labelAt.y}px)` }}
            data-testid="edge-label"
            data-edge={id}
          >
            {data.text}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
});

const edgeTypes = { routed: RoutedEdgeView };

const FIT = { padding: 0.04, minZoom: 0.2, maxZoom: 1.1 };

export interface GraphProps {
  modules: ArchitectureModule[];
  edges: ModuleEdge[];
  locale: "tr" | "en";
  selected: string | null;
  selectedEdge: string | null;
  viewport: Viewport | null;
  onViewport: (v: Viewport) => void;
  onSelectModule: (slug: string | null) => void;
  onSelectEdge: (from: string, to: string) => void;
}

export function ArchitectureGraph(props: GraphProps) {
  return (
    <ReactFlowProvider>
      <Graph {...props} />
    </ReactFlowProvider>
  );
}

function Graph({ modules, edges, locale, selected, selectedEdge, viewport, onViewport, onSelectModule, onSelectEdge }: GraphProps) {
  const t = useTranslations("architecture");
  const flow = useReactFlow();
  const layout = useMemo(() => layoutGraph(modules, edges), [modules, edges]);
  // Until the user pans or zooms (or a saved view exists), the whole graph stays in view,
  // also when the layout changes (a selected module brings its own edges).
  const userMoved = useRef(viewport !== null);
  const layoutKey = useMemo(() => [...layout.nodes].map(([k, p]) => `${k}:${Math.round(p.x)},${Math.round(p.y)}`).join("|"), [layout]);
  const zoomBy = (dir: "in" | "out") => {
    userMoved.current = true;
    void (dir === "in" ? flow.zoomIn() : flow.zoomOut()).then(() => onViewport(flow.getViewport()));
  };
  // fitView does nothing before React Flow has measured the nodes: wait for that.
  const measured = useNodesInitialized();
  useEffect(() => {
    if (userMoved.current || !measured) return;
    const id = requestAnimationFrame(() => void flow.fitView(FIT));
    return () => cancelAnimationFrame(id);
  }, [layoutKey, measured, flow]);
  // The box follows the graph's shape (wide graphs get a lower box), so fitting does not shrink the text for nothing.
  const bounds = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const p of layout.nodes.values()) {
      w = Math.max(w, p.x + NODE_WIDTH);
      h = Math.max(h, p.y + NODE_HEIGHT);
    }
    return { w: Math.max(w, NODE_WIDTH) + 24, h: Math.max(h, NODE_HEIGHT) + 24 };
  }, [layout]);
  const near = useMemo(() => {
    const s = new Set<string>();
    if (!selected) return s;
    for (const e of edges) {
      if (e.from === selected) s.add(e.to);
      if (e.to === selected) s.add(e.from);
    }
    return s;
  }, [edges, selected]);
  const edgeSel = selectedEdge?.split(">") ?? null;

  const nodes: ModuleNode[] = modules.map((m) => ({
    id: m.slug,
    type: "module",
    position: layout.nodes.get(m.slug) ?? { x: 0, y: 0 },
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
    ariaLabel: `${m.name[locale]} (${m.slug}), ${t("files", { count: m.files.length })}`,
    selected: m.slug === selected,
    data: {
      name: m.name[locale],
      slug: m.slug,
      files: m.files.length,
      filesLabel: t("files", { count: m.files.length }),
      inCycle: edges.some((e) => e.inCycle && (e.from === m.slug || e.to === m.slug)),
      state: m.slug === selected ? "selected" : selected ? (near.has(m.slug) ? "near" : "dim") : edgeSel ? (edgeSel.includes(m.slug) ? "near" : "dim") : "normal",
    },
  }));

  const flowEdges: RoutedEdge[] = edges.map((e) => {
    const key = edgeKey(e.from, e.to);
    const route = layout.edges.get(key);
    const active = key === selectedEdge || (selected !== null && (e.from === selected || e.to === selected));
    const dim = (selected !== null || selectedEdge !== null) && !active;
    // Colour marks the selection only; a mutual pair is marked in the label (⇄), so dense graphs stay readable.
    const color = active ? "var(--accent)" : "var(--muted)";
    return {
      id: key,
      type: "routed",
      source: e.from,
      target: e.to,
      ariaLabel: `${e.from} → ${e.to}: ${t("importsCount", { count: e.count })}${e.typeOnly ? `, ${t("typeOnlyCount", { count: e.typeOnly })}` : ""}${e.mutual ? `, ${t("mutual")}` : ""}`,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      style: { stroke: color, strokeWidth: active ? 2.5 : 1 + Math.min(2, Math.log10(e.count + 1)), strokeDasharray: e.runtime === 0 ? "6 4" : undefined, opacity: dim ? 0.12 : 1 },
      data: {
        active,
        showLabel: !dim,
        points: route?.points ?? [],
        labelAt: route?.label ?? { x: 0, y: 0 },
        text: `${e.mutual ? "⇄ " : ""}${e.count}${e.typeOnly && e.runtime ? ` (${e.typeOnly}T)` : ""}`,
      },
    };
  });
  // Highlighted edges last, so they are drawn on top of the dimmed ones (edges stay under the nodes).
  flowEdges.sort((a, b) => Number(a.data?.active) - Number(b.data?.active));

  return (
    <div className="relative max-h-[720px] min-h-[360px] w-full rounded-md border border-border bg-background" style={{ aspectRatio: `${bounds.w} / ${bounds.h}` }} data-testid="architecture-graph">
      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        nodesFocusable
        edgesFocusable
        minZoom={0.2}
        maxZoom={2}
        // First open (no saved view): the whole graph fits, also when a module comes from the URL.
        fitView={!viewport}
        fitViewOptions={FIT}
        defaultViewport={viewport ?? undefined}
        onMoveEnd={(e, v) => {
          // Programmatic moves (fitView) have no event. Only the user's own view is kept (and restored
          // after a language, theme or tab change); otherwise the graph is fitted again.
          if (!e) return;
          userMoved.current = true;
          onViewport(v);
        }}
        onNodeClick={(_e, n) => onSelectModule(n.id === selected ? null : n.id)}
        onEdgeClick={(_e, ed) => onSelectEdge(ed.source, ed.target)}
        onPaneClick={() => onSelectModule(null)}
        proOptions={{ hideAttribution: true }}
        aria-label={t("graphLabel")}
      />
      <div className="absolute right-2 top-2 flex flex-col overflow-hidden rounded-md border border-border bg-surface text-sm shadow-sm">
        <button type="button" className="px-2.5 py-1 hover:bg-surface-raised" onClick={() => zoomBy("in")} aria-label={t("zoomIn")} title={t("zoomIn")}>
          +
        </button>
        <button type="button" className="border-t border-border px-2.5 py-1 hover:bg-surface-raised" onClick={() => zoomBy("out")} aria-label={t("zoomOut")} title={t("zoomOut")}>
          −
        </button>
        <button type="button" className="border-t border-border px-2.5 py-1 hover:bg-surface-raised" onClick={() => ((userMoved.current = false), void flow.fitView(FIT))} aria-label={t("fit")} title={t("fit")} data-testid="graph-fit">
          ⤢
        </button>
      </div>
    </div>
  );
}
