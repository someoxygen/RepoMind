"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { type AskErrorCode, type AskEvent, type AskHistoryItem, type Citation, type SavedAnswersResponse, askEventSchema, savedAnswersResponse } from "@/contracts/ask";
import { AlertIcon, SpinnerIcon } from "@/components/icons";
import { AnswerMarkdown } from "./answer-markdown";

type ClientError = AskErrorCode | "NETWORK";
type TurnState = "searching" | "generating" | "done" | "cancelled" | "failed";

export interface Turn {
  id: string;
  question: string;
  answer: string;
  citations: Citation[];
  state: TurnState;
  model?: string;
  noEvidence?: boolean;
  incomplete?: boolean;
  fallback?: { model: string; reason: string }[];
  error?: { code: ClientError; retryAfterSec?: number };
}

/** Errors after which saved answers are shown (the live chain ended: 3.5 FL -> 3.1 FL -> saved answers). */
const SAVED_ONLY: ReadonlySet<ClientError> = new Set(["QUOTA_EXHAUSTED", "REGION_UNAVAILABLE", "LIVE_ASK_DISABLED", "UPSTREAM_UNAVAILABLE", "RATE_LIMITED"]);
const storageKey = (id: string) => `repomind:ask:${id}`;

/** Parses one SSE stream into events; tolerant of chunk boundaries. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<AskEvent> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    let cut: number;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      const parsed = askEventSchema.safeParse(JSON.parse(data));
      if (parsed.success) yield parsed.data as AskEvent;
    }
  }
}

function restoreTurns(snapshotId: string): Turn[] {
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(storageKey(snapshotId));
    return raw ? (JSON.parse(raw) as Turn[]).map((x) => (x.state === "searching" || x.state === "generating" ? { ...x, state: "cancelled" } : x)) : [];
  } catch {
    return [];
  }
}

function historyFor(turns: readonly Turn[]): AskHistoryItem[] {
  return turns
    .filter((t) => t.state === "done" && t.answer)
    .slice(-6)
    .flatMap((t) => [
      { role: "user" as const, content: t.question },
      { role: "assistant" as const, content: t.answer.slice(0, 8_000), paths: [...new Set(t.citations.map((c) => c.path))].slice(0, 12) },
    ]);
}

export function AskPanel({
  snapshotId,
  onOpenCitation,
  pending,
  onPendingSent,
}: {
  snapshotId: string;
  onOpenCitation: (c: Citation) => void;
  /** A prepared question (Architecture tab, "Explain this module"), sent once. */
  pending?: { id: string; question: string } | null;
  onPendingSent?: () => void;
}) {
  const t = useTranslations("ask");
  const locale = useLocale();
  // History lives in this tab only (plan §9.3). The panel renders only on the client (after the status fetch).
  const [turns, setTurns] = useState<Turn[]>(() => restoreTurns(snapshotId));
  const [question, setQuestion] = useState("");
  const controller = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);
  const busy = turns.some((x) => x.state === "searching" || x.state === "generating");

  useEffect(() => {
    if (!busy) sessionStorage.setItem(storageKey(snapshotId), JSON.stringify(turns.slice(-20)));
  }, [turns, busy, snapshotId]);
  useEffect(() => () => controller.current?.abort(), []);

  const update = useCallback((id: string, fn: (t: Turn) => Turn) => setTurns((all) => all.map((x) => (x.id === id ? fn(x) : x))), []);

  const run = useCallback(
    async (q: string, replaceId?: string) => {
      const id = replaceId ?? crypto.randomUUID();
      // A retry sends only the turns before it.
      const at = replaceId ? turns.findIndex((x) => x.id === id) : -1;
      const prior = at >= 0 ? turns.slice(0, at) : turns;
      const fresh: Turn = { id, question: q, answer: "", citations: [], state: "searching" };
      setTurns(replaceId ? (all) => all.map((x) => (x.id === id ? fresh : x)) : (all) => [...all, fresh]);
      const ac = new AbortController();
      controller.current = ac;
      let finished = false;
      try {
        const res = await fetch(`/api/snapshots/${snapshotId}/ask`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ question: q, history: historyFor(prior), locale }),
          signal: ac.signal,
        });
        if (!res.ok || !res.body) {
          const body = (await res.json().catch(() => null)) as { code?: ClientError; details?: { retryAfterSec?: number } } | null;
          update(id, (x) => ({ ...x, state: "failed", error: { code: body?.code ?? "INTERNAL", retryAfterSec: body?.details?.retryAfterSec } }));
          return;
        }
        for await (const ev of readSse(res.body)) {
          if (ev.type === "status") update(id, (x) => ({ ...x, state: ev.stage, model: ev.model ?? x.model }));
          else if (ev.type === "delta") update(id, (x) => ({ ...x, state: "generating", answer: x.answer + ev.text }));
          else if (ev.type === "citation") update(id, (x) => ({ ...x, citations: [...x.citations, ev.citation] }));
          else if (ev.type === "done") {
            finished = true;
            update(id, (x) => ({ ...x, state: "done", model: ev.model, noEvidence: ev.noEvidence, incomplete: ev.incomplete, fallback: ev.fallback }));
          } else {
            finished = true;
            update(id, (x) => ({ ...x, state: "failed", error: { code: ev.code, retryAfterSec: ev.details?.retryAfterSec } }));
          }
        }
        if (!finished) update(id, (x) => ({ ...x, state: "failed", error: { code: "NETWORK" } }));
      } catch {
        if (ac.signal.aborted) update(id, (x) => ({ ...x, state: "cancelled" }));
        else update(id, (x) => ({ ...x, state: "failed", error: { code: "NETWORK" } }));
      } finally {
        if (controller.current === ac) controller.current = null;
      }
    },
    [locale, snapshotId, turns, update],
  );

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length]);

  const sentPending = useRef<string | null>(null);
  useEffect(() => {
    if (!pending || busy || sentPending.current === pending.id) return;
    sentPending.current = pending.id;
    onPendingSent?.();
    void run(pending.question);
  }, [pending, busy, run, onPendingSent]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (q.length < 2 || busy) return;
    setQuestion("");
    void run(q);
  };
  const lastSavedOnly = [...turns].reverse().find((x) => x.error && SAVED_ONLY.has(x.error.code))?.error?.code;

  return (
    <section className="flex flex-col gap-4" aria-label={t("label")}>
      <p className="rounded-md border border-warning bg-surface px-3 py-2 text-sm" data-testid="data-notice">
        {t("notice")}
      </p>

      {turns.length === 0 && <p className="text-sm text-muted">{t("empty")}</p>}
      <ol className="flex flex-col gap-5" aria-live="polite" data-testid="turns">
        {turns.map((turn) => (
          <TurnView key={turn.id} turn={turn} onCite={onOpenCitation} onRetry={() => void run(turn.question, turn.id)} retryDisabled={busy} />
        ))}
      </ol>
      <div ref={bottom} />

      {lastSavedOnly && <SavedAnswers snapshotId={snapshotId} reason={lastSavedOnly} onCite={onOpenCitation} />}

      <form onSubmit={submit} className="sticky bottom-0 flex flex-col gap-2 border-t border-border bg-background py-3">
        <label htmlFor="ask-input" className="sr-only">
          {t("inputLabel")}
        </label>
        <textarea
          id="ask-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
          }}
          rows={2}
          maxLength={1000}
          placeholder={t("placeholder")}
          className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-base"
          data-testid="ask-input"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted">{t("hint")}</span>
          {busy ? (
            <button type="button" onClick={() => controller.current?.abort()} className="rounded-md border border-border px-4 py-2 text-sm font-medium hover:bg-surface-raised" data-testid="stop">
              {t("stop")}
            </button>
          ) : (
            <button type="submit" disabled={question.trim().length < 2} className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-contrast disabled:opacity-50" data-testid="ask-submit">
              {t("submit")}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function TurnView({ turn, onCite, onRetry, retryDisabled }: { turn: Turn; onCite: (c: Citation) => void; onRetry: () => void; retryDisabled: boolean }) {
  const t = useTranslations("ask");
  const citations = new Map(turn.citations.map((c) => [c.id, c]));
  const citeLabel = (c: Citation) => t("citeLabel", { path: c.path, start: c.startLine, end: c.endLine });
  const partial = turn.answer.length > 0 && turn.state !== "done";
  const retryable = turn.state === "cancelled" || (turn.state === "failed" && turn.error && !SAVED_ONLY.has(turn.error.code) && turn.error.code !== "INVALID_REQUEST");

  return (
    <li className="flex flex-col gap-2" data-testid="turn" data-state={turn.state} data-error={turn.error?.code}>
      <p className="self-end rounded-lg bg-surface-raised px-3 py-2 font-medium wrap-anywhere sm:max-w-[85%]">{turn.question}</p>
      <div className="rounded-lg border border-border bg-surface px-3 py-2">
        {(turn.state === "searching" || (turn.state === "generating" && !turn.answer)) && (
          <p className="flex items-center gap-2 text-sm text-muted" role="status">
            <SpinnerIcon /> {turn.state === "searching" ? t("searching") : t("generating", { model: turn.model ?? "" })}
          </p>
        )}
        {turn.answer && <AnswerMarkdown text={turn.answer} citations={citations} onCite={onCite} citeLabel={citeLabel} />}
        {turn.noEvidence && (
          <p className="mt-2 flex items-start gap-2 rounded border border-warning px-2 py-1.5 text-sm" data-testid="no-evidence">
            <AlertIcon className="mt-0.5 shrink-0 text-warning" />
            {t("noEvidence")}
          </p>
        )}
        {turn.incomplete && <p className="mt-2 text-sm text-warning">{t("incomplete")}</p>}
        {turn.state === "cancelled" && <p className="mt-1 text-sm text-muted" data-testid="cancelled">{partial ? t("cancelledPartial") : t("cancelled")}</p>}
        {turn.state === "failed" && turn.error && <ErrorView error={turn.error} partial={partial} />}

        {turn.citations.length > 0 && (
          <details className="mt-2 text-sm" open={turn.state === "done"}>
            <summary className="cursor-pointer text-muted">{t("sources", { count: turn.citations.length })}</summary>
            <ul className="mt-1 flex flex-col gap-1">
              {turn.citations.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => onCite(c)} className="text-left font-mono text-xs text-accent hover:underline wrap-anywhere" dir="ltr">
                    [{c.id.slice(1)}] {c.path}:{c.startLine}-{c.endLine}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span data-testid="model-label">
            {turn.model ? t("model", { model: turn.model }) : ""}
            {turn.fallback && turn.fallback.length > 0 && <> · {t("fallback", { models: turn.fallback.map((f) => f.model).join(", ") })}</>}
          </span>
          {retryable && (
            <button type="button" onClick={onRetry} disabled={retryDisabled} className="rounded border border-border px-2 py-1 font-medium text-text hover:bg-surface-raised disabled:opacity-50" data-testid="retry">
              {t("retry")}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function ErrorView({ error, partial }: { error: NonNullable<Turn["error"]>; partial: boolean }) {
  const t = useTranslations("ask.errors");
  const key = (["QUOTA_EXHAUSTED", "REGION_UNAVAILABLE", "LIVE_ASK_DISABLED", "RATE_LIMITED", "STREAM_INTERRUPTED", "NETWORK", "ANSWER_BLOCKED", "SNAPSHOT_NOT_READY", "UPSTREAM_UNAVAILABLE"] as const).find((k) => k === error.code) ?? "INTERNAL";
  return (
    <p className="mt-2 flex items-start gap-2 text-sm text-danger" role="alert" data-testid="ask-error">
      <AlertIcon className="mt-0.5 shrink-0" />
      <span>
        {partial && <strong className="mr-1">{t("partial")}</strong>}
        {t(key, { seconds: error.retryAfterSec ?? 60 })}
      </span>
    </p>
  );
}

function SavedAnswers({ snapshotId, reason, onCite }: { snapshotId: string; reason: ClientError; onCite: (c: Citation) => void }) {
  const t = useTranslations("ask");
  const locale = useLocale() as "tr" | "en";
  const [data, setData] = useState<SavedAnswersResponse | null | "error">(null);
  useEffect(() => {
    fetch(`/api/snapshots/${snapshotId}/questions`)
      .then(async (r) => setData(r.ok ? savedAnswersResponse.parse(await r.json()) : "error"))
      .catch(() => setData("error"));
  }, [snapshotId]);
  return (
    <section className="rounded-md border border-border bg-surface p-3" data-testid="saved-answers" data-reason={reason}>
      <h2 className="font-semibold">{t("savedTitle")}</h2>
      {data === null && <p className="text-sm text-muted">{t("savedLoading")}</p>}
      {data === "error" && <p className="text-sm text-danger">{t("savedError")}</p>}
      {data && data !== "error" && data.items.filter((i) => i.answer).length === 0 && <p className="text-sm text-muted">{t("savedNone")}</p>}
      {data && data !== "error" && (
        <ul className="mt-2 flex flex-col gap-2">
          {data.items
            .filter((i) => i.answer)
            .map((i) => (
              <li key={i.id}>
                <details>
                  <summary className="cursor-pointer font-medium">{i.question[locale]}</summary>
                  {/* Never present a hand-edited answer as model output. */}
                  <p className="mt-1 text-xs text-muted" data-testid="saved-origin" data-origin={i.origin}>
                    {i.origin === "reviewed" ? t("savedOriginReviewed") : i.model ? t("savedOriginModel", { model: i.model }) : t("savedOriginModelUnknown")}
                  </p>
                  <AnswerMarkdown text={i.answer![locale]} citations={new Map(i.citations.map((c) => [c.id, c]))} onCite={onCite} citeLabel={(c) => t("citeLabel", { path: c.path, start: c.startLine, end: c.endLine })} />
                </details>
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
