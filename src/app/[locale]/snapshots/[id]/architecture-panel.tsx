"use client";

import type { Viewport } from "@xyflow/react";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { type ArchitectureModule, type ArchitectureResponse, type EdgeImportsResponse, type ModuleEdge, architectureResponse, edgeImportsResponse } from "@/contracts/architecture";
import { AlertIcon, SpinnerIcon } from "@/components/icons";
import { InlineCode } from "./inline-code";
import { EDGE_THRESHOLDS, connections, defaultThreshold, edgeKey, parseEdgeKey, visibleGraph } from "./architecture-view";

// React Flow and dagre load only when the diagram is shown.
const ArchitectureGraph = dynamic(() => import("./architecture-graph").then((m) => m.ArchitectureGraph), {
  ssr: false,
  loading: () => <div className="h-[420px] animate-pulse rounded-md border border-border bg-surface" />,
});

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ok"; data: ArchitectureResponse };

export interface ArchitectureState {
  module: string | null;
  edge: string | null;
  view: "graph" | "list" | null;
  tests: boolean;
  min: number | null;
}

const viewportKey = (id: string, tests: boolean) => `repomind:arch:${id}:viewport:${tests ? "tests" : "code"}`;

function readViewport(id: string, tests: boolean): Viewport | null {
  try {
    const raw = sessionStorage.getItem(viewportKey(id, tests));
    const v = raw ? (JSON.parse(raw) as Viewport) : null;
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.zoom) ? v : null;
  } catch {
    return null;
  }
}

/** Mobile (narrow screens) defaults to the list view (Stage 4 step 13). */
function prefersList(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
}

export function ArchitecturePanel({
  snapshotId,
  state,
  onState,
  onOpenFile,
  onExplain,
}: {
  snapshotId: string;
  state: ArchitectureState;
  onState: (next: Partial<Record<keyof ArchitectureState, string | null>>) => void;
  onOpenFile: (path: string, line?: number, end?: number) => void;
  onExplain: (question: string) => void;
}) {
  const t = useTranslations("architecture");
  const locale = useLocale() as "tr" | "en";
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [isList] = useState(prefersList);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/snapshots/${snapshotId}/architecture`, { signal: controller.signal })
      .then(async (r) => setLoad(r.ok ? { kind: "ok", data: architectureResponse.parse(await r.json()) } : { kind: "error" }))
      .catch(() => !controller.signal.aborted && setLoad({ kind: "error" }));
    return () => controller.abort();
  }, [snapshotId]);

  const saveViewport = useCallback((v: Viewport) => sessionStorage.setItem(viewportKey(snapshotId, state.tests), JSON.stringify(v)), [snapshotId, state.tests]);

  if (load.kind === "loading")
    return (
      <p className="flex items-center gap-2 text-sm text-muted" role="status">
        <SpinnerIcon /> {t("loading")}
      </p>
    );
  if (load.kind === "error")
    return (
      <p className="flex items-center gap-2 text-sm text-danger" role="alert">
        <AlertIcon /> {t("error")}
      </p>
    );
  const data = load.data;
  if (data.modules.length === 0) return <p className="text-sm text-muted">{t("empty")}</p>;

  const view = state.view ?? (isList ? "list" : "graph");
  const selectedModule = data.modules.find((m) => m.slug === state.module) ?? null;
  // A selected test module shows tests even when the toggle is off.
  const showTests = state.tests || selectedModule?.kind === "tests";
  const min = state.min ?? defaultThreshold(data, showTests);
  const edgeSel = parseEdgeKey(state.edge);
  const selectedEdge = edgeSel ? (data.edges.find((e) => e.from === edgeSel.from && e.to === edgeSel.to) ?? null) : null;
  const g = visibleGraph(data, { showTests, minImports: min, selected: selectedModule?.slug ?? null });
  const hidden = g.hiddenByTests + g.hiddenByThreshold;
  const nameOf = (slug: string) => data.modules.find((m) => m.slug === slug)?.name[locale] ?? slug;

  const selectModule = (slug: string | null) => onState({ module: slug, edge: null });
  const selectEdge = (from: string, to: string) => onState({ edge: edgeKey(from, to), module: null });

  return (
    <section className="flex flex-col gap-3" aria-label={t("label")} data-testid="architecture">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <div role="group" aria-label={t("view")} className="flex overflow-hidden rounded-md border border-border">
          {(["graph", "list"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => onState({ view: v })}
              className={`px-3 py-1.5 font-medium ${view === v ? "bg-accent text-accent-contrast" : "bg-surface hover:bg-surface-raised"}`}
              data-testid={`view-${v}`}
            >
              {t(v === "graph" ? "viewGraph" : "viewList")}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={state.tests} onChange={(e) => onState({ tests: e.target.checked ? "1" : null })} data-testid="show-tests" />
          {t("showTests")}
        </label>
        <label className="flex items-center gap-2">
          {t("minImports")}
          <select value={min} onChange={(e) => onState({ min: e.target.value })} className="rounded border border-border bg-surface px-1.5 py-1" data-testid="min-imports">
            {EDGE_THRESHOLDS.map((n) => (
              <option key={n} value={n}>
                {t("minImportsValue", { count: n })}
              </option>
            ))}
          </select>
        </label>
      </div>

      <p className="text-sm text-muted" data-testid="graph-counts">
        {t("counts", { modules: g.modules.length, edges: g.edges.length })}
        {hidden > 0 && (
          <>
            {" · "}
            <span data-testid="hidden-edges">
              {t("hiddenEdges", { count: hidden })} (
              {[g.hiddenByTests ? t("hiddenByTests", { count: g.hiddenByTests }) : null, g.hiddenByThreshold ? t("hiddenByThreshold", { count: g.hiddenByThreshold, min }) : null].filter(Boolean).join(", ")})
            </span>
          </>
        )}
        {data.unassignedFiles > 0 && <> · {t("unassigned", { count: data.unassignedFiles })}</>}
      </p>
      <Cycles data={data} nameOf={nameOf} onSelectEdge={selectEdge} />

      {view === "graph" ? (
        <>
          <Legend />
          <ArchitectureGraph
            key={`${showTests}`}
            modules={g.modules}
            edges={g.edges}
            locale={locale}
            selected={selectedModule?.slug ?? null}
            selectedEdge={selectedEdge ? edgeKey(selectedEdge.from, selectedEdge.to) : null}
            viewport={readViewport(snapshotId, showTests)}
            onViewport={saveViewport}
            onSelectModule={selectModule}
            onSelectEdge={selectEdge}
          />
          <div className="rounded-md border border-border bg-surface p-3" aria-live="polite" data-testid="architecture-details">
            {selectedModule ? (
              <ModuleDetails snapshotId={snapshotId} data={data} module={selectedModule} nameOf={nameOf} onSelectEdge={selectEdge} onOpenFile={onOpenFile} onExplain={onExplain} hiddenTests={!showTests} />
            ) : selectedEdge ? (
              <EdgeDetails snapshotId={snapshotId} edge={selectedEdge} nameOf={nameOf} onOpenFile={onOpenFile} onSelectModule={selectModule} />
            ) : (
              <p className="text-sm text-muted">{t("selectHint")}</p>
            )}
          </div>
        </>
      ) : (
        <ModuleList hiddenTests={!showTests} snapshotId={snapshotId} data={data} modules={g.modules} selected={selectedModule?.slug ?? null} selectedEdge={selectedEdge} nameOf={nameOf} onSelectModule={selectModule} onSelectEdge={selectEdge} onOpenFile={onOpenFile} onExplain={onExplain} />
      )}
    </section>
  );
}

function Legend() {
  const t = useTranslations("architecture");
  const line = (style: React.CSSProperties) => (
    <svg width="28" height="8" aria-hidden="true" className="shrink-0">
      <line x1="0" y1="4" x2="28" y2="4" strokeWidth="2" style={style} />
    </svg>
  );
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" data-testid="graph-legend">
      <li className="flex items-center gap-1.5">
        {line({ stroke: "var(--muted)" })} {t("legendRuntime")}
      </li>
      <li className="flex items-center gap-1.5">
        {line({ stroke: "var(--muted)", strokeDasharray: "6 4" })} {t("legendType")}
      </li>
      <li className="flex items-center gap-1.5">
        <span className="font-mono">⇄ 12</span> {t("legendMutual")}
      </li>
      <li className="flex items-center gap-1.5">
        <span className="font-mono">12 (3T)</span> {t("legendTypeCount")}
      </li>
    </ul>
  );
}

function Cycles({ data, nameOf, onSelectEdge }: { data: ArchitectureResponse; nameOf: (s: string) => string; onSelectEdge: (from: string, to: string) => void }) {
  const t = useTranslations("architecture");
  const mutual = data.edges.filter((e) => e.mutual && e.from < e.to);
  if (data.cycles.length === 0) return <p className="text-sm text-muted">{t("noCycles")}</p>;
  return (
    <details className="rounded-md border border-warning bg-surface px-3 py-2 text-sm" data-testid="cycles">
      <summary className="cursor-pointer font-medium">
        ⟲ {t("cycles", { count: data.cycles.length })}
        {mutual.length > 0 && ` · ${t("mutualPairs", { count: mutual.length })}`}
      </summary>
      <ul className="mt-2 flex flex-col gap-1">
        {data.cycles.map((c) => (
          <li key={c.join()}>{t("cycleItem", { modules: c.map(nameOf).join(", ") })}</li>
        ))}
        {mutual.map((e) => (
          <li key={edgeKey(e.from, e.to)}>
            <button type="button" className="text-accent hover:underline" onClick={() => onSelectEdge(e.from, e.to)}>
              {nameOf(e.from)} ⇄ {nameOf(e.to)}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ModuleDetails({
  snapshotId,
  data,
  module: m,
  nameOf,
  onSelectEdge,
  onOpenFile,
  onExplain,
  inline,
  hiddenTests,
}: {
  snapshotId: string;
  data: ArchitectureResponse;
  module: ArchitectureModule;
  /** Tests are hidden in the diagram: the test module in these lists gets a "hidden in the diagram" badge. */
  hiddenTests: boolean;
  nameOf: (s: string) => string;
  onSelectEdge: (from: string, to: string) => void;
  onOpenFile: (path: string, line?: number, end?: number) => void;
  onExplain: (q: string) => void;
  inline?: boolean;
}) {
  const t = useTranslations("architecture");
  const locale = useLocale() as "tr" | "en";
  const c = connections(data, m.slug);
  const [open, setOpen] = useState<string | null>(null);
  const isHiddenTests = (slug: string) => hiddenTests && data.modules.find((x) => x.slug === slug)?.kind === "tests";
  const edgeRow = (e: ModuleEdge, other: string) => (
    <li key={edgeKey(e.from, e.to)} className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="text-left text-accent hover:underline" onClick={() => (inline ? setOpen(open === edgeKey(e.from, e.to) ? null : edgeKey(e.from, e.to)) : onSelectEdge(e.from, e.to))} aria-expanded={inline ? open === edgeKey(e.from, e.to) : undefined} data-testid="module-edge">
          {nameOf(other)}
        </button>
        {isHiddenTests(other) && (
          <span className="rounded border border-border px-1.5 text-xs text-muted" data-testid="hidden-in-diagram">
            {t("hiddenInDiagram")}
          </span>
        )}
        <span className="text-xs text-muted">
          {t("importsCount", { count: e.count })}
          {e.typeOnly > 0 && ` · ${t("typeOnlyCount", { count: e.typeOnly })}`}
          {e.mutual && ` · ⇄ ${t("mutual")}`}
        </span>
      </div>
      {inline && open === edgeKey(e.from, e.to) && <EdgeLines snapshotId={snapshotId} edge={e} onOpenFile={onOpenFile} />}
    </li>
  );
  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="module-details" data-slug={m.slug}>
      {!inline && (
        <header>
          <h2 className="text-base font-semibold">{m.name[locale]}</h2>
          <p className="font-mono text-xs text-muted" dir="ltr">
            {m.slug} · {m.pathPatterns.join(", ")}
          </p>
        </header>
      )}
      <p data-testid="module-description">{m.description ? <InlineCode text={m.description[locale]} /> : <span className="text-muted">{t("noDescription")}</span>}</p>
      {c.cycle && <p className="text-warning">⟲ {t("inCycle", { modules: c.cycle.filter((s) => s !== m.slug).map(nameOf).join(", ") })}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <h3 className="font-medium">{t("outgoing")}</h3>
          {c.outgoing.length ? <ul className="mt-1 flex flex-col gap-1">{c.outgoing.map((e) => edgeRow(e, e.to))}</ul> : <p className="text-muted">{t("none")}</p>}
        </div>
        <div>
          <h3 className="font-medium">{t("incoming")}</h3>
          {c.incoming.length ? <ul className="mt-1 flex flex-col gap-1">{c.incoming.map((e) => edgeRow(e, e.from))}</ul> : <p className="text-muted">{t("none")}</p>}
        </div>
      </div>
      <details open={!inline}>
        <summary className="cursor-pointer font-medium">
          {t("showFiles")} ({m.files.length})
        </summary>
        <ul className="mt-1 flex max-h-64 flex-col gap-0.5 overflow-auto">
          {m.files.map((f) => (
            <li key={f}>
              <button type="button" className="text-left font-mono text-xs text-accent hover:underline wrap-anywhere" dir="ltr" onClick={() => onOpenFile(f)} data-testid="module-file">
                {f}
              </button>
            </li>
          ))}
        </ul>
      </details>
      {m.kind !== "tests" && (
        <div>
          <button
            type="button"
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-contrast"
            onClick={() => onExplain(t("explainQuestion", { name: m.name[locale], patterns: m.pathPatterns.join(", ") }))}
            data-testid="explain-module"
          >
            {t("explain")}
          </button>
        </div>
      )}
    </div>
  );
}

function EdgeDetails({ snapshotId, edge, nameOf, onOpenFile, onSelectModule }: { snapshotId: string; edge: ModuleEdge; nameOf: (s: string) => string; onOpenFile: (p: string, l?: number, end?: number) => void; onSelectModule: (s: string) => void }) {
  const t = useTranslations("architecture");
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="edge-details">
      <h2 className="text-base font-semibold">
        <button type="button" className="hover:underline" onClick={() => onSelectModule(edge.from)}>
          {nameOf(edge.from)}
        </button>
        {" → "}
        <button type="button" className="hover:underline" onClick={() => onSelectModule(edge.to)}>
          {nameOf(edge.to)}
        </button>
      </h2>
      <p className="text-muted">
        {t("importsCount", { count: edge.count })}
        {edge.typeOnly > 0 && ` · ${t("typeOnlyCount", { count: edge.typeOnly })}`}
        {edge.mutual && ` · ⇄ ${t("mutual")}`}
      </p>
      <h3 className="font-medium">{t("edgeLines")}</h3>
      <EdgeLines snapshotId={snapshotId} edge={edge} onOpenFile={onOpenFile} />
    </div>
  );
}

function EdgeLines({ snapshotId, edge, onOpenFile }: { snapshotId: string; edge: ModuleEdge; onOpenFile: (p: string, l?: number, end?: number) => void }) {
  const t = useTranslations("architecture");
  const key = edgeKey(edge.from, edge.to);
  const [result, setResult] = useState<{ key: string; data: EdgeImportsResponse | "error" } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/snapshots/${snapshotId}/architecture/edge?from=${encodeURIComponent(edge.from)}&to=${encodeURIComponent(edge.to)}`, { signal: controller.signal })
      .then(async (r) => setResult({ key, data: r.ok ? edgeImportsResponse.parse(await r.json()) : "error" }))
      .catch(() => !controller.signal.aborted && setResult({ key, data: "error" }));
    return () => controller.abort();
  }, [snapshotId, edge.from, edge.to, key]);
  const data = result?.key === key ? result.data : null;
  if (!data) return <p className="text-muted">{t("edgeLoading")}</p>;
  if (data === "error") return <p className="text-danger">{t("edgeError")}</p>;
  return (
    <div className="flex flex-col gap-1">
      <ul className="flex max-h-72 flex-col gap-0.5 overflow-auto" data-testid="edge-lines">
        {data.imports.map((i) => (
          <li key={`${i.source}:${i.line}:${i.target}`} className="flex flex-wrap items-baseline gap-x-2">
            <button type="button" className="text-left font-mono text-xs text-accent hover:underline wrap-anywhere" dir="ltr" onClick={() => onOpenFile(i.source, i.line, i.endLine)} data-testid="edge-line">
              {i.source}:{i.line}
              {i.endLine > i.line ? `-${i.endLine}` : ""}
            </button>
            <span className="font-mono text-xs text-muted wrap-anywhere" dir="ltr">
              {i.specifier} → {i.target}
            </span>
            {i.typeOnly && <span className="rounded border border-border px-1 text-[10px] uppercase text-muted">{t("typeOnlyBadge")}</span>}
          </li>
        ))}
      </ul>
      {data.total > data.imports.length && <p className="text-xs text-muted">{t("edgeMore", { shown: data.imports.length, total: data.total })}</p>}
    </div>
  );
}

/** Keyboard and screen-reader view with the same information as the diagram (Stage 4 step 13). */
function ModuleList({
  hiddenTests,
  snapshotId,
  data,
  modules,
  selected,
  selectedEdge,
  nameOf,
  onSelectModule,
  onSelectEdge,
  onOpenFile,
  onExplain,
}: {
  hiddenTests: boolean;
  snapshotId: string;
  data: ArchitectureResponse;
  modules: ArchitectureModule[];
  selected: string | null;
  selectedEdge: ModuleEdge | null;
  nameOf: (s: string) => string;
  onSelectModule: (s: string | null) => void;
  onSelectEdge: (from: string, to: string) => void;
  onOpenFile: (p: string, l?: number, end?: number) => void;
  onExplain: (q: string) => void;
}) {
  const t = useTranslations("architecture");
  const locale = useLocale() as "tr" | "en";
  const order = [...modules].sort((a, b) => (a.kind === "tests" ? 1 : 0) - (b.kind === "tests" ? 1 : 0) || b.files.length - a.files.length);
  return (
    <div className="flex flex-col gap-3">
      {selectedEdge && (
        <div className="rounded-md border border-border bg-surface p-3">
          <EdgeDetails snapshotId={snapshotId} edge={selectedEdge} nameOf={nameOf} onOpenFile={onOpenFile} onSelectModule={onSelectModule} />
        </div>
      )}
      <ul className="flex flex-col gap-2" data-testid="module-list">
        {order.map((m) => {
          const c = connections(data, m.slug);
          const open = selected === m.slug;
          return (
            <li key={m.slug} className={`rounded-md border bg-surface ${open ? "border-accent" : "border-border"}`} data-testid="module-item" data-slug={m.slug}>
              <h2>
                <button type="button" aria-expanded={open} aria-controls={`module-${m.slug}`} onClick={() => onSelectModule(open ? null : m.slug)} className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left">
                  <span className="font-semibold">{m.name[locale]}</span>
                  <span className="font-mono text-xs text-muted" dir="ltr">
                    {m.slug} · {t("files", { count: m.files.length })} · ↗ {c.outgoing.length} · ↙ {c.incoming.length}
                    {c.cycle ? " · ⟲" : ""}
                  </span>
                </button>
              </h2>
              {open && (
                <div id={`module-${m.slug}`} className="border-t border-border px-3 py-2">
                  <ModuleDetails snapshotId={snapshotId} data={data} module={m} nameOf={nameOf} onSelectEdge={onSelectEdge} onOpenFile={onOpenFile} onExplain={onExplain} inline hiddenTests={hiddenTests} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
