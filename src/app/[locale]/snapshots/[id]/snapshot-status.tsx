"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { INDEX_STAGES, type SnapshotStatusResponse, snapshotStatusResponse } from "@/contracts/snapshots";
import { AlertIcon, CheckIcon, CircleIcon, SpinnerIcon } from "@/components/icons";

const POLL_MS = 2_000; // spec §5: poll every 2 seconds, no WebSocket

type Load =
  | { kind: "loading" }
  | { kind: "notFound" }
  | { kind: "ok"; data: SnapshotStatusResponse; pollError: boolean };

export function SnapshotStatusPanel({ id }: { id: string }) {
  const t = useTranslations("snapshot");
  const [load, setLoad] = useState<Load>({ kind: "loading" });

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
          <p className="text-sm text-muted">{t(`stages.${data.job.stage ?? "queued"}`)} · {format.number(data.job.progress / 100, { style: "percent" })}</p>
        </div>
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
            {t("failedMessage", { code: data.errorCode ?? "UNKNOWN" })}
          </p>
        )}
        {pollError && <p className="text-sm text-warning">{t("pollError")}</p>}
      </div>
    </section>
  );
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
