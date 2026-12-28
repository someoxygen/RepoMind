"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { type SnapshotFileResponse, snapshotFileResponse } from "@/contracts/ask";
import { CloseIcon, SpinnerIcon } from "@/components/icons";

type FileLoad = { kind: "loading" } | { kind: "error"; notFound: boolean } | { kind: "ok"; file: SnapshotFileResponse };

/**
 * Shows one indexed file at the snapshot commit, with the cited lines
 * highlighted and a GitHub link pinned to that commit. Side panel on wide
 * screens, full screen on mobile.
 */
export function CodePanel({ snapshotId, path, lines, onClose }: { snapshotId: string; path: string; lines: { start: number; end: number } | null; onClose: () => void }) {
  const t = useTranslations("codePanel");
  const key = `${snapshotId}\n${path}`;
  const [result, setResult] = useState<{ key: string; load: FileLoad } | null>(null);
  const load: FileLoad = result?.key === key ? result.load : { kind: "loading" };
  const firstLine = useRef<HTMLSpanElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const setLoad = (l: FileLoad) => setResult({ key, load: l });
    fetch(`/api/snapshots/${snapshotId}/files?path=${encodeURIComponent(path)}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return setLoad({ kind: "error", notFound: res.status === 404 });
        setLoad({ kind: "ok", file: snapshotFileResponse.parse(await res.json()) });
      })
      .catch(() => !controller.signal.aborted && setLoad({ kind: "error", notFound: false }));
    return () => controller.abort();
  }, [snapshotId, path, key]);

  useEffect(() => {
    if (load.kind === "ok") firstLine.current?.scrollIntoView({ block: "center" });
  }, [load.kind, lines?.start]);

  useEffect(() => {
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fileLines = load.kind === "ok" ? load.file.content.split("\n") : [];
  const githubUrl = load.kind === "ok" ? `${load.file.url}${lines ? (lines.start === lines.end ? `#L${lines.start}` : `#L${lines.start}-L${lines.end}`) : ""}` : null;

  return (
    <aside
      className="fixed inset-0 z-40 flex flex-col bg-surface lg:sticky lg:top-4 lg:z-auto lg:h-[calc(100dvh-8rem)] lg:rounded-md lg:border lg:border-border"
      aria-label={t("label")}
      data-testid="code-panel"
      data-path={path}
    >
      <header className="flex items-start gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-sm font-medium wrap-anywhere" dir="ltr">
            {path}
          </p>
          <p className="text-xs text-muted">
            {lines ? t("lines", { start: lines.start, end: lines.end }) : t("wholeFile")}
            {load.kind === "ok" && <> · {t("commit", { sha: load.file.commitSha.slice(0, 7) })}</>}
          </p>
        </div>
        {githubUrl && (
          <a href={githubUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 rounded border border-border px-2 py-1 text-xs font-medium hover:bg-surface-raised" data-testid="github-link">
            {t("openOnGithub")}
          </a>
        )}
        <button ref={closeButton} type="button" onClick={onClose} className="shrink-0 rounded p-1.5 hover:bg-surface-raised" aria-label={t("close")} data-testid="code-panel-close">
          <CloseIcon />
        </button>
      </header>
      {/* Focusable so keyboard users can scroll long files (axe: scrollable-region-focusable). */}
      <div className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:outline-accent" tabIndex={0} role="region" aria-label={path}>
        {load.kind === "loading" && (
          <p className="flex items-center gap-2 p-4 text-sm text-muted">
            <SpinnerIcon /> {t("loading")}
          </p>
        )}
        {load.kind === "error" && <p className="p-4 text-sm text-danger">{load.notFound ? t("notFound") : t("error")}</p>}
        {load.kind === "ok" && (
          <pre className="min-w-max py-2 font-mono text-xs leading-5" dir="ltr" data-testid="code-lines">
            {fileLines.map((line, i) => {
              const n = i + 1;
              const hit = lines !== null && n >= lines.start && n <= lines.end;
              return (
                <span key={n} ref={hit && n === lines.start ? firstLine : undefined} className={`flex ${hit ? "bg-citation-bg" : ""}`} data-line={n} data-highlighted={hit || undefined}>
                  <span className={`w-12 shrink-0 select-none pr-3 text-right ${hit ? "text-citation" : "text-muted"}`} aria-hidden="true">
                    {n}
                  </span>
                  <span className="pr-4">{line || " "}</span>
                </span>
              );
            })}
          </pre>
        )}
      </div>
    </aside>
  );
}
