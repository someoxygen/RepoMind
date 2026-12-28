"use client";

import "@xyflow/react/dist/base.css";
import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Viewport } from "@xyflow/react";
import { useTranslations } from "next-intl";
import { type CSSProperties, type RefObject, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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

/**
 * Fitting never goes below zoom 1: the smallest text (slug, edge labels) is 11 px at zoom 1, so it stays
 * readable. A graph that does not fit opens at this scale and is panned (drag, or the mouse wheel; Ctrl +
 * wheel or the buttons zoom).
 */
const FIT = { padding: 0.04, minZoom: 1, maxZoom: 1.1 };
/** Space kept around the box when it is widened to the viewport (px). */
const EDGE_GAP = 16;

/**
 * On wide screens (and when the panel is not sharing the row with the code panel) the box is widened
 * beyond the page column to the viewport width, measured so it never causes horizontal scrolling.
 */
function useWideBox(ref: RefObject<HTMLDivElement | null>, enabled: boolean): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el?.parentElement) {
      setStyle({});
      return;
    }
    const parent = el.parentElement;
    const update = () => {
      const vw = document.documentElement.clientWidth;
      const r = parent.getBoundingClientRect();
      if (vw < 1024 || r.width < vw / 2) return setStyle({});
      setStyle({ width: vw - 2 * EDGE_GAP, marginLeft: EDGE_GAP - r.left, maxWidth: "none" });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(parent);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [ref, enabled]);
  return style;
}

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
  // Size of the graph at zoom 1; the box is as tall as this needs (up to the viewport).
  const bounds = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const p of layout.nodes.values()) {
      w = Math.max(w, p.x + NODE_WIDTH);
      h = Math.max(h, p.y + NODE_HEIGHT);
    }
    return { w: Math.max(w, NODE_WIDTH) + 24, h: Math.max(h, NODE_HEIGHT) + 24 };
  }, [layout]);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const wide = useWideBox(box, !full);
  const [overflows, setOverflows] = useState(false);
  // Fits the graph; when it does not fit at the readable scale it opens at the left edge (the layout
  // runs left to right, so that is where the flow starts), vertically centred where possible.
  const fit = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const over = bounds.w > w || bounds.h > h;
    setOverflows(over);
    // Nodes have fixed sizes (width/height are passed), so fitView works before React Flow measures them.
    if (!over) return void flow.fitView(FIT);
    void flow.setViewport({ x: 8, y: bounds.h > h ? 8 : (h - bounds.h) / 2, zoom: 1 });
  }, [bounds, flow]);
  useEffect(() => {
    if (userMoved.current) return;
    const id = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(id);
  }, [layoutKey, fit, full, wide.width]);
  // Full screen: Escape leaves it, and the page behind does not scroll.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [full]);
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
    <div
      ref={box}
      className={full ? "fixed inset-0 z-50 bg-background" : "relative w-full rounded-md border border-border bg-background"}
      // As tall as the graph at zoom 1 needs, up to the viewport (minus header and controls).
      style={full ? undefined : { ...wide, height: `min(${bounds.h + 48}px, calc(100dvh - 8rem))`, minHeight: 360 }}
      data-testid="architecture-graph"
      data-fullscreen={full ? "true" : undefined}
      role={full ? "dialog" : undefined}
      aria-modal={full ? true : undefined}
      aria-label={full ? t("graphLabel") : undefined}
    >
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
        panOnScroll
        zoomOnScroll={false}
        // First open (no saved view): fit() places the graph, also when a module comes from the URL.
        onInit={() => !userMoved.current && fit()}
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
      {overflows && (
        <p className="pointer-events-none absolute bottom-2 left-2 rounded bg-surface/90 px-2 py-1 text-xs text-muted shadow-sm" data-testid="graph-pan-hint">
          {t("panHint")}
        </p>
      )}
      <div className="absolute right-2 top-2 flex flex-col overflow-hidden rounded-md border border-border bg-surface text-sm shadow-sm">
        <button type="button" className="px-2.5 py-1 hover:bg-surface-raised" onClick={() => zoomBy("in")} aria-label={t("zoomIn")} title={t("zoomIn")}>
          +
        </button>
        <button type="button" className="border-t border-border px-2.5 py-1 hover:bg-surface-raised" onClick={() => zoomBy("out")} aria-label={t("zoomOut")} title={t("zoomOut")}>
          −
        </button>
        <button type="button" className="border-t border-border px-2.5 py-1 hover:bg-surface-raised" onClick={() => ((userMoved.current = false), fit())} aria-label={t("fit")} title={t("fit")} data-testid="graph-fit">
          ⤢
        </button>
        <button
          type="button"
          className="border-t border-border px-2.5 py-1 hover:bg-surface-raised"
          onClick={() => setFull((f) => !f)}
          aria-pressed={full}
          aria-label={full ? t("exitFullscreen") : t("fullscreen")}
          title={full ? t("exitFullscreen") : t("fullscreen")}
          data-testid="graph-fullscreen"
        >
          {full ? "✕" : "⛶"}
        </button>
      </div>
    </div>
  );
}
