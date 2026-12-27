"use client";

import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useCallback } from "react";
import type { Citation } from "@/contracts/ask";
import { AskPanel } from "./ask-panel";
import { CodePanel } from "./code-panel";
import { SnapshotStatusPanel, useSnapshotStatus } from "./snapshot-status";

const TABS = ["ask", "status"] as const;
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
 * Snapshot page: Ask and Status tabs, plus the code panel. State lives in
 * the URL (?tab=ask&file=lib/x.js&L=10-20) so a citation can be shared.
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

  const setParams = useCallback((next: Record<string, string | null>) => {
    const p = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    const q = p.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}`);
  }, []);
  const openCitation = useCallback((c: Citation) => setParams({ file: c.path, L: c.startLine === c.endLine ? String(c.startLine) : `${c.startLine}-${c.endLine}` }), [setParams]);
  const closePanel = useCallback(() => setParams({ file: null, L: null }), [setParams]);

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
      <div role="tablist" aria-label={t("tabs")} className="flex gap-1 border-b border-border">
        {TABS.map((name) => (
          <button
            key={name}
            role="tab"
            type="button"
            aria-selected={tab === name}
            aria-controls={`panel-${name}`}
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
          {tab === "ask" ? <AskPanel snapshotId={id} onOpenCitation={openCitation} /> : <SnapshotStatusPanel load={load} />}
        </div>
        {file && <CodePanel snapshotId={id} path={file} lines={lines} onClose={closePanel} />}
      </div>
    </div>
  );
}
