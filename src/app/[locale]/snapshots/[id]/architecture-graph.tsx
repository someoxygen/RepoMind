"use client";

import "@xyflow/react/dist/base.css";
import { type Edge, Handle, MarkerType, type Node, type NodeProps, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Viewport } from "@xyflow/react";
import { useTranslations } from "next-intl";
import { memo, useMemo } from "react";
import type { ArchitectureModule, ModuleEdge } from "@/contracts/architecture";
import { NODE_HEIGHT, NODE_WIDTH, edgeKey, layoutGraph } from "./architecture-view";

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
  const positions = useMemo(() => layoutGraph(modules, edges), [modules, edges]);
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
    position: positions.get(m.slug) ?? { x: 0, y: 0 },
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

  const flowEdges: Edge[] = edges.map((e) => {
    const key = edgeKey(e.from, e.to);
    const active = key === selectedEdge || (selected !== null && (e.from === selected || e.to === selected));
    const dim = (selected !== null || selectedEdge !== null) && !active;
    // Colour marks the selection only; a mutual pair is marked in the label (⇄), so dense graphs stay readable.
    const color = active ? "var(--accent)" : "var(--muted)";
    return {
      id: key,
      source: e.from,
      target: e.to,
      label: `${e.mutual ? "⇄ " : ""}${e.count}${e.typeOnly && e.runtime ? ` (${e.typeOnly}T)` : ""}`,
      ariaLabel: `${e.from} → ${e.to}: ${t("importsCount", { count: e.count })}${e.typeOnly ? `, ${t("typeOnlyCount", { count: e.typeOnly })}` : ""}${e.mutual ? `, ${t("mutual")}` : ""}`,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16 },
      style: { stroke: color, strokeWidth: active ? 2.5 : 1 + Math.min(2, Math.log10(e.count + 1)), strokeDasharray: e.runtime === 0 ? "6 4" : undefined, opacity: dim ? 0.12 : 1 },
      labelStyle: { fill: "var(--text)", fontSize: 11, opacity: dim ? 0.2 : 1 },
      labelBgStyle: { fill: "var(--surface)", opacity: dim ? 0.2 : 0.9 },
      labelBgPadding: [3, 1] as [number, number],
      data: { active },
    };
  });
  // Highlighted edges last, so they are drawn on top of the dimmed ones (edges stay under the nodes).
  flowEdges.sort((a, b) => Number(a.data?.active) - Number(b.data?.active));

  return (
    <div className="relative h-[620px] rounded-md border border-border bg-background" data-testid="architecture-graph">
      <ReactFlow
        nodes={nodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        nodesFocusable
        edgesFocusable
        minZoom={0.2}
        maxZoom={2}
        fitView={!viewport && !selected}
        fitViewOptions={{ padding: 0.08, minZoom: 0.75 }}
        // A module opened from the URL: frame it and its neighbours, not the whole graph.
        onInit={(inst) => {
          if (!viewport && selected) void inst.fitView({ nodes: [selected, ...near].map((id) => ({ id })), padding: 0.15, minZoom: 0.6, maxZoom: 1 });
        }}
        defaultViewport={viewport ?? undefined}
        onMoveEnd={(_e, v) => onViewport(v)}
        onNodeClick={(_e, n) => onSelectModule(n.id === selected ? null : n.id)}
        onEdgeClick={(_e, ed) => onSelectEdge(ed.source, ed.target)}
        onPaneClick={() => onSelectModule(null)}
        proOptions={{ hideAttribution: true }}
        aria-label={t("graphLabel")}
      />
      <div className="absolute right-2 top-2 flex flex-col overflow-hidden rounded-md border border-border bg-surface text-sm shadow-sm">
        <button type="button" className="px-2.5 py-1 hover:bg-surface-raised" onClick={() => void flow.zoomIn()} aria-label={t("zoomIn")} title={t("zoomIn")}>
          +
        </button>
        <button type="button" className="border-t border-border px-2.5 py-1 hover:bg-surface-raised" onClick={() => void flow.zoomOut()} aria-label={t("zoomOut")} title={t("zoomOut")}>
          −
        </button>
        <button type="button" className="border-t border-border px-2.5 py-1 hover:bg-surface-raised" onClick={() => void flow.fitView({ padding: 0.08, minZoom: 0.75 })} aria-label={t("fit")} title={t("fit")} data-testid="graph-fit">
          ⤢
        </button>
      </div>
    </div>
  );
}
