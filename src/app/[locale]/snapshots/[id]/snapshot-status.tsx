"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { CHUNK_SKIP_REASON_KEYS, INDEX_ERROR_CODES, INDEX_STAGES, SKIP_REASON_KEYS, type SnapshotStatusResponse, snapshotStatusResponse } from "@/contracts/snapshots";
import { AlertIcon, CheckIcon, CircleIcon, SpinnerIcon } from "@/components/icons";

const POLL_MS = 2_000; // spec §5: poll every 2 seconds, no WebSocket

export type SnapshotLoad =
  | { kind: "loading" }
  | { kind: "notFound" }
  | { kind: "ok"; data: SnapshotStatusResponse; pollError: boolean };

/** Polls the snapshot status every 2 s until it is ready or failed. */
export function useSnapshotStatus(id: string): SnapshotLoad {
  const [load, setLoad] = useState<SnapshotLoad>({ kind: "loading" });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const poll = async () => {
      let terminal = false;
      try {
        const res = await fetch(`/api/snapshots/${id}`, { signal: controller.signal, cache: "no-store" });
        if (res.status === 404) {
          setLoad({ kind: "notFound" });
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = snapshotStatusResponse.parse(await res.json());
        setLoad({ kind: "ok", data, pollError: false });
        terminal = data.status === "ready" || data.status === "failed";
      } catch {
        if (controller.signal.aborted) return;
        setLoad((prev) => (prev.kind === "ok" ? { ...prev, pollError: true } : prev));
      }
      if (!terminal) timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [id]);
  return load;
}

export function SnapshotStatusPanel({ load }: { load: SnapshotLoad }) {
  const t = useTranslations("snapshot");
  if (load.kind === "loading") return <StatusSkeleton label={t("loading")} />;
  if (load.kind === "notFound") {
    return (
      <section className="py-8">
        <h1 className="text-2xl font-semibold">{t("notFoundTitle")}</h1>
        <p className="mt-2 text-muted">{t("notFoundBody")}</p>
      </section>
    );
  }
  return <StatusView data={load.data} pollError={load.pollError} />;
}

function StatusView({ data, pollError }: { data: SnapshotStatusResponse; pollError: boolean }) {
  const t = useTranslations("snapshot");
  const format = useFormatter();
  const repo = `${data.repository.owner}/${data.repository.name}`;
  const lastDone = data.lastCompletedStage ? INDEX_STAGES.indexOf(data.lastCompletedStage) : -1;
  const ready = data.status === "ready";
  const failed = data.status === "failed";

  return (
    <section className="flex max-w-2xl flex-col gap-6" aria-busy={!ready && !failed}>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold wrap-anywhere">{t("title", { repo })}</h1>
          {data.isFake && (
            <span className="rounded border border-warning px-2 py-0.5 text-xs font-medium text-warning" data-testid="fake-badge">
              {t("fakeBadge")}
            </span>
          )}
        </div>
        {data.isFake && <p className="text-sm text-muted">{t("fakeNote")}</p>}
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted">
          <div className="flex gap-1.5">
            <dt>{t("commit")}:</dt>
            <dd className="font-mono wrap-anywhere">{data.commitSha.slice(0, 12)}</dd>
          </div>
          <div>
            <dd>{t("created", { date: format.dateTime(new Date(data.createdAt), { dateStyle: "medium", timeStyle: "short", timeZone: browserTimeZone() }) })}</dd>
          </div>
          {data.job && (
            <div>
              <dd>{t("attempts", { count: data.job.attempts })}</dd>
            </div>
          )}
        </dl>
      </header>

      <ol className="flex flex-col gap-2" data-testid="stage-list">
        {INDEX_STAGES.map((stage, index) => {
          const state = index <= lastDone || ready ? "done" : !failed && data.job?.stage === stage ? "current" : "pending";
          return (
            <li
              key={stage}
              data-stage={stage}
              data-state={state}
              className={`flex items-center gap-3 rounded-md border px-3 py-2.5 ${state === "current" ? "border-accent bg-surface" : "border-border bg-surface"}`}
            >
              <span className={state === "done" ? "text-success" : state === "current" ? "text-accent" : "text-muted"}>
                {state === "done" ? <CheckIcon /> : state === "current" ? <SpinnerIcon /> : <CircleIcon />}
              </span>
              <span className="flex-1 font-medium">{t(`stages.${stage}`)}</span>
              <span className="text-sm text-muted">{t(`stageState.${state}`)}</span>
            </li>
          );
        })}
      </ol>

      {!ready && !failed && data.job && (
        <div className="flex flex-col gap-1">
          <div
            role="progressbar"
            aria-label={t("progressLabel")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={data.job.progress}
            className="h-2 overflow-hidden rounded-full bg-surface-raised"
          >
            <div className="h-full bg-accent transition-[width]" style={{ width: `${data.job.progress}%` }} />
          </div>
          <p className="text-sm text-muted" data-testid="progress-text">
            {t(`stages.${data.job.stage ?? "queued"}`)} · {format.number(data.job.progress / 100, { style: "percent" })}
            {data.job.progressDetail && <> · <ProgressDetail detail={data.job.progressDetail} /></>}
          </p>
        </div>
      )}

      {!ready && !failed && data.job?.status === "queued" && data.job.errorCode && (
        <p className="rounded-md border border-warning px-3 py-2 text-sm" data-testid="job-waiting">
          {data.job.errorCode === "EMBEDDING_QUOTA"
            ? t("deferred", { time: formatTime(data.job.runAfter) })
            : t("retrying", { code: data.job.errorCode, time: formatTime(data.job.runAfter) })}
        </p>
      )}

      <div role="status" aria-live="polite">
        {ready && (
          <p className="inline-flex items-center gap-2 font-medium text-success" data-testid="status-ready">
            <CheckIcon />
            {t("readyMessage")}
          </p>
        )}
        {failed && (
          <p className="inline-flex items-center gap-2 font-medium text-danger">
            <AlertIcon />
            {t("failedMessage", { reason: t(`errors.${knownError(data.errorCode)}`) })}
          </p>
        )}
        {pollError && <p className="text-sm text-warning">{t("pollError")}</p>}
      </div>

      {!data.isFake && <StatsView data={data} />}
    </section>
  );

  function formatTime(iso: string) {
    return format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: browserTimeZone() });
  }
}

function knownError(code: string | null): (typeof INDEX_ERROR_CODES)[number] {
  return (INDEX_ERROR_CODES as readonly string[]).includes(code ?? "") ? (code as (typeof INDEX_ERROR_CODES)[number]) : "UNKNOWN";
}

function ProgressDetail({ detail }: { detail: NonNullable<NonNullable<SnapshotStatusResponse["job"]>["progressDetail"]> }) {
  const t = useTranslations("snapshot");
  const format = useFormatter();
  if (detail.unit === "bytes") return <>{t("progressDetail.bytes", { done: formatBytes(detail.done, format.number) })}</>;
  return <>{t(`progressDetail.${detail.unit}`, { done: format.number(detail.done), total: format.number(detail.total ?? detail.done) })}</>;
}

function StatsView({ data }: { data: SnapshotStatusResponse }) {
  const t = useTranslations("snapshot");
  const format = useFormatter();
  const s = data.stats;
  const skipped = SKIP_REASON_KEYS.flatMap((reason) => {
    const n = s.skipped?.[reason] ?? 0;
    return n > 0 ? [{ reason, n, examples: s.skippedExamples?.[reason] ?? [] }] : [];
  });
  const skippedTotal = skipped.reduce((sum, x) => sum + x.n, 0);
  const skippedChunks = CHUNK_SKIP_REASON_KEYS.flatMap((reason) => {
    const n = s.skippedChunks?.[reason] ?? 0;
    return n > 0 ? [{ reason, n, examples: s.skippedChunkExamples?.[reason] ?? [] }] : [];
  });
  const skippedChunksTotal = skippedChunks.reduce((sum, x) => sum + x.n, 0);
  const totalMs = Object.values(s.durationsMs ?? {}).reduce((a, b) => a + (b ?? 0), 0);
  const rows: [string, string][] = [];
  if (s.files !== undefined) rows.push([t("statFiles"), format.number(s.files)]);
  if (s.chunks !== undefined) rows.push([t("statChunks"), format.number(s.chunks)]);
  if (s.modules !== undefined) rows.push([t("statModules"), format.number(s.modules)]);
  if (s.splitChunks) rows.push([t("statSplitChunks"), format.number(s.splitChunks)]);
  if (s.embedding) rows.push([t("statEmbeddings"), t("statEmbeddingsValue", { embedded: format.number(s.embedding.embedded), cached: format.number(s.embedding.cached) })]);
  if (s.imports) rows.push([t("statImports"), t("statImportsValue", { unresolved: format.number(s.imports.unresolved), local: format.number(s.imports.local), rate: format.number(s.imports.unresolvedLocalRate, { style: "percent", maximumFractionDigits: 1 }) })]);
  if (data.status === "ready" && totalMs > 0) rows.push([t("statDuration"), format.number(totalMs / 1000, { style: "unit", unit: "second", maximumFractionDigits: 1 })]);
  if (rows.length === 0 && s.skipped === undefined) return null;

  return (
    <section className="flex flex-col gap-4" data-testid="snapshot-stats">
      {rows.length > 0 && (
        <div>
          <h2 className="mb-2 text-lg font-semibold">{t("resultTitle")}</h2>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="mb-1 font-medium sm:mb-0">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {skippedChunksTotal > 0 && (
        <div data-testid="skipped-chunks">
          <h2 className="mb-2 text-lg font-semibold">{t("skippedChunksTitle", { count: format.number(skippedChunksTotal) })}</h2>
          <p className="mb-2 text-sm text-muted">{t("skippedChunksNote")}</p>
          <ul className="flex flex-col gap-1.5 text-sm">
            {skippedChunks.map(({ reason, n, examples }) => (
              <li key={reason} data-reason={reason}>
                <details>
                  <summary className="cursor-pointer">
                    <span className="font-medium">{t(`chunkSkipReasons.${reason}`)}</span> <span className="text-muted">· {format.number(n)}</span>
                  </summary>
                  {examples.length > 0 && (
                    <ul aria-label={t("skippedExamples")} className="mt-1 ml-4 list-disc text-muted">
                      {examples.map((p) => (
                        <li key={p} className="font-mono text-xs wrap-anywhere" dir="ltr">
                          {p}
                        </li>
                      ))}
                    </ul>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
      {s.skipped !== undefined && (
        <div data-testid="skipped-files">
          <h2 className="mb-2 text-lg font-semibold">{t("skippedTitle", { count: format.number(skippedTotal) })}</h2>
          {skipped.length === 0 ? (
            <p className="text-sm text-muted">{t("skippedNone")}</p>
          ) : (
            <ul className="flex flex-col gap-1.5 text-sm">
              {skipped.map(({ reason, n, examples }) => (
                <li key={reason} data-reason={reason}>
                  <details>
                    <summary className="cursor-pointer">
                      <span className="font-medium">{t(`skipReasons.${reason}`)}</span> <span className="text-muted">· {format.number(n)}</span>
                    </summary>
                    {examples.length > 0 && (
                      <ul aria-label={t("skippedExamples")} className="mt-1 ml-4 list-disc text-muted">
                        {examples.map((p) => (
                          <li key={p} className="font-mono text-xs wrap-anywhere" dir="ltr">
                            {p}
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function formatBytes(bytes: number, number: ReturnType<typeof useFormatter>["number"]): string {
  if (bytes < 1024 * 1024) return number(bytes / 1024, { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 });
  return number(bytes / (1024 * 1024), { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });
}

function StatusSkeleton({ label }: { label: string }) {
  return (
    <section className="flex max-w-2xl flex-col gap-3" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="h-8 w-2/3 rounded bg-surface-raised motion-safe:animate-pulse" />
      <div className="h-4 w-1/2 rounded bg-surface-raised motion-safe:animate-pulse" />
      {INDEX_STAGES.map((s) => (
        <div key={s} className="h-11 rounded-md bg-surface-raised motion-safe:animate-pulse" />
      ))}
    </section>
  );
}

/** This panel renders only on the client (after fetch), so the visitor's zone is safe to use. */
function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
