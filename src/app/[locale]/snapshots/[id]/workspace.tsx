"use client";

import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import type { Citation } from "@/contracts/ask";
import { type ArchitectureState, ArchitecturePanel } from "./architecture-panel";
import { AskPanel } from "./ask-panel";
import { CodePanel } from "./code-panel";
import { SnapshotStatusPanel, useSnapshotStatus } from "./snapshot-status";
import { SummaryPanel } from "./summary-panel";

const TABS = ["ask", "summary", "architecture", "status"] as const;
type Tab = (typeof TABS)[number];

/** "10-20" or "10" -> range; anything else -> null. */
export function parseLines(value: string | null): { start: number; end: number } | null {
  const m = /^(\d{1,7})(?:-(\d{1,7}))?$/.exec(value ?? "");
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2] ?? m[1]);
  return start >= 1 && end >= start ? { start, end } : null;
}

/**
 * Snapshot page: Ask, Summary, Architecture and Status tabs, plus the code
 * panel. State lives in the URL (?tab=architecture&module=lib-core&file=lib/x.js&L=10-20)
 * so a citation or a module can be shared and survives a language change;
 * the diagram's pan and zoom are kept in sessionStorage.
 */
export function SnapshotWorkspace({ id }: { id: string }) {
  const t = useTranslations("workspace");
  const load = useSnapshotStatus(id);
  const params = useSearchParams();
  // Fake pipeline jobs have no files: nothing to ask, status only.
  const ready = load.kind === "ok" && load.data.status === "ready" && !load.data.isFake;
  const tab: Tab = ready ? ((TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "ask") : "status";
  const file = params.get("file");
  const lines = parseLines(params.get("L"));
  const min = Number(params.get("min"));
  const arch: ArchitectureState = {
    module: params.get("module"),
    edge: params.get("edge"),
    view: params.get("view") === "list" ? "list" : params.get("view") === "graph" ? "graph" : null,
    tests: params.get("tests") === "1",
    min: Number.isInteger(min) && min > 0 ? min : null,
  };
  // "Explain this module": a prepared question the Ask tab sends once.
  const [pending, setPending] = useState<{ id: string; question: string } | null>(null);

  const setParams = useCallback((next: Record<string, string | null>) => {
    const p = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    const q = p.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}`);
  }, []);
  // Focus goes back to what opened the code panel (a citation, a file button) when it closes.
  // Rendered Markdown can remount its buttons, so the opener is also kept as "n-th element with this test id".
  const opener = useRef<{ el: HTMLElement; testId: string | null; index: number } | null>(null);
  const rememberOpener = () => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body || el.closest("[data-testid=code-panel]")) return;
    const testId = el.getAttribute("data-testid");
    const index = testId ? Array.from(document.querySelectorAll(`[data-testid="${testId}"]`)).indexOf(el) : -1;
    opener.current = { el, testId, index };
  };
  const openCitation = useCallback((c: Citation) => (rememberOpener(), setParams({ file: c.path, L: c.startLine === c.endLine ? String(c.startLine) : `${c.startLine}-${c.endLine}` })), [setParams]);
  const closePanel = useCallback(() => setParams({ file: null, L: null }), [setParams]);
  // After the panel is gone (the URL update is async), give focus back to its opener.
  useEffect(() => {
    if (file || !opener.current) return;
    const { el, testId, index } = opener.current;
    opener.current = null;
    const target = el.isConnected ? el : testId && index >= 0 ? document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)[index] : undefined;
    target?.focus();
  }, [file]);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = TABS.indexOf(tab as (typeof TABS)[number]);
    const to = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i - 1 + TABS.length) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setParams({ tab: TABS[to]! });
    tabRefs.current[to]?.focus();
  };
  const openFile = useCallback((path: string, line?: number, end?: number) => (rememberOpener(), setParams({ file: path, L: line ? (end && end > line ? `${line}-${end}` : String(line)) : null })), [setParams]);
  const explain = useCallback(
    (question: string) => {
      setPending({ id: crypto.randomUUID(), question });
      setParams({ tab: "ask" });
    },
    [setParams],
  );

  if (!ready) return <SnapshotStatusPanel load={load} />;
  const repo = `${load.data.repository.owner}/${load.data.repository.name}`;

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold wrap-anywhere">{repo}</h1>
        <p className="text-sm text-muted">
          {t("commit")} <span className="font-mono">{load.data.commitSha.slice(0, 12)}</span>
        </p>
      </header>
      <div role="tablist" aria-label={t("tabs")} className="flex flex-wrap gap-x-1 border-b border-border" onKeyDown={onTabKey}>
        {TABS.map((name, i) => (
          <button
            key={name}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            role="tab"
            type="button"
            aria-selected={tab === name}
            // WAI-ARIA tabs: only the selected tab is in the Tab order; arrows move between tabs.
            tabIndex={tab === name ? 0 : -1}
            aria-controls={tab === name ? `panel-${name}` : undefined}
            id={`tab-${name}`}
            onClick={() => setParams({ tab: name })}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === name ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}
            data-testid={`tab-${name}`}
          >
            {t(`tab.${name}`)}
          </button>
        ))}
      </div>
      <div className={file ? "grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : ""}>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="min-w-0">
          {tab === "ask" ? (
            <AskPanel snapshotId={id} onOpenCitation={openCitation} pending={pending} onPendingSent={() => setPending(null)} />
          ) : tab === "summary" ? (
            <SummaryPanel snapshotId={id} onOpenFile={openFile} onShowArchitecture={() => setParams({ tab: "architecture" })} />
          ) : tab === "architecture" ? (
            <ArchitecturePanel snapshotId={id} state={arch} onState={setParams} onOpenFile={openFile} onExplain={explain} />
          ) : (
            <SnapshotStatusPanel load={load} />
          )}
        </div>
        {file && <CodePanel snapshotId={id} path={file} lines={lines} onClose={closePanel} />}
      </div>
    </div>
  );
}
