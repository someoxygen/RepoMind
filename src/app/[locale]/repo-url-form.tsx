"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState } from "react";
import { AlertIcon, SpinnerIcon } from "@/components/icons";
import { apiErrorSchema } from "@/contracts/errors";
import { parseGitHubUrl } from "@/contracts/github-url";
import { submitRepositoryResponse } from "@/contracts/snapshots";
import { useRouter } from "@/i18n/navigation";

const SUBMIT_ERRORS = ["INDEXING_DISABLED", "RATE_LIMITED", "REPO_NOT_FOUND", "UPSTREAM_UNAVAILABLE", "INTERNAL"] as const;
type SubmitError = (typeof SUBMIT_ERRORS)[number];
type State = { kind: "idle" } | { kind: "invalid" } | { kind: "submitting" } | { kind: "error"; code: SubmitError; seconds: number };

/** Validates locally, then POST /api/repositories and opens the snapshot page. */
export function RepoUrlForm() {
  const t = useTranslations("home");
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });
  const inputId = useId();
  const messageId = useId();

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state.kind === "submitting") return;
    const value = new FormData(event.currentTarget).get("url");
    if (typeof value !== "string" || !parseGitHubUrl(value)) return setState({ kind: "invalid" });
    setState({ kind: "submitting" });
    try {
      const res = await fetch("/api/repositories", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: value }) });
      const json: unknown = await res.json();
      const ok = submitRepositoryResponse.safeParse(json);
      if (res.ok && ok.success) return router.push(`/snapshots/${ok.data.snapshotId}`);
      const err = apiErrorSchema.safeParse(json);
      if (err.success && err.data.code === "INVALID_REQUEST") return setState({ kind: "invalid" });
      const code = err.success && (SUBMIT_ERRORS as readonly string[]).includes(err.data.code) ? (err.data.code as SubmitError) : "INTERNAL";
      const seconds = err.success && typeof err.data.details?.retryAfterSeconds === "number" ? err.data.details.retryAfterSeconds : 60;
      setState({ kind: "error", code, seconds });
    } catch {
      setState({ kind: "error", code: "INTERNAL", seconds: 60 });
    }
  };

  const showMessage = state.kind !== "idle";
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-2">
      <label htmlFor={inputId} className="text-sm font-medium">
        {t("urlLabel")}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={inputId}
          name="url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={t("urlPlaceholder")}
          aria-invalid={state.kind === "invalid"}
          aria-describedby={showMessage ? messageId : undefined}
          onChange={() => (state.kind === "invalid" || state.kind === "error") && setState({ kind: "idle" })}
          className="min-h-11 w-full min-w-0 flex-1 rounded-md border border-border bg-surface px-3 font-mono text-sm text-text placeholder:text-muted aria-invalid:border-danger"
        />
        <button
          type="submit"
          disabled={state.kind === "submitting"}
          className="min-h-11 shrink-0 rounded-md bg-accent px-4 font-medium text-accent-contrast hover:opacity-90 disabled:opacity-60"
        >
          {t("submit")}
        </button>
      </div>
      <p id={messageId} role="status" aria-live="polite" className="min-h-5 text-sm" data-testid="submit-status">
        {state.kind === "invalid" && (
          <span className="inline-flex items-center gap-1.5 text-danger">
            <AlertIcon />
            {t("invalidUrl")}
          </span>
        )}
        {state.kind === "submitting" && (
          <span className="inline-flex items-center gap-1.5 text-muted">
            <SpinnerIcon />
            {t("submitting")}
          </span>
        )}
        {state.kind === "error" && (
          <span className="inline-flex items-start gap-1.5 text-danger" data-error={state.code}>
            <AlertIcon />
            {t(`submitErrors.${state.code}`, { seconds: state.seconds })}
          </span>
        )}
      </p>
    </form>
  );
}
