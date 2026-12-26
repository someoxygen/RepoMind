"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState } from "react";
import { AlertIcon } from "@/components/icons";
import { parseGitHubUrl } from "@/modules/repository";

type State = "idle" | "invalid" | "unavailable";

/** Stage 1: validates the URL; indexing itself arrives in Stage 2. */
export function RepoUrlForm() {
  const t = useTranslations("home");
  const [state, setState] = useState<State>("idle");
  const inputId = useId();
  const messageId = useId();

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("url");
    setState(typeof value === "string" && parseGitHubUrl(value) ? "unavailable" : "invalid");
  };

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
          aria-invalid={state === "invalid"}
          aria-describedby={state === "idle" ? undefined : messageId}
          onChange={() => state !== "idle" && setState("idle")}
          className="min-h-11 w-full min-w-0 flex-1 rounded-md border border-border bg-surface px-3 font-mono text-sm text-text placeholder:text-muted aria-invalid:border-danger"
        />
        <button type="submit" className="min-h-11 shrink-0 rounded-md bg-accent px-4 font-medium text-accent-contrast hover:opacity-90">
          {t("submit")}
        </button>
      </div>
      <p id={messageId} role="status" aria-live="polite" className="min-h-5 text-sm">
        {state === "invalid" && (
          <span className="inline-flex items-center gap-1.5 text-danger">
            <AlertIcon />
            {t("invalidUrl")}
          </span>
        )}
        {state === "unavailable" && <span className="text-muted">{t("notAvailable")}</span>}
      </p>
    </form>
  );
}
