"use client";

import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { type SummaryResponse, TECH_CATEGORIES, type Technology, summaryResponse } from "@/contracts/architecture";
import { AlertIcon, SpinnerIcon } from "@/components/icons";
import { InlineCode } from "./inline-code";

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ok"; data: SummaryResponse };

/**
 * Summary tab (Stage 4 step 7): purpose, technologies, entry points, reading
 * order, languages, license and commit. Every path opens in the code panel;
 * facts link to the manifest line they came from.
 */
export function SummaryPanel({ snapshotId, onOpenFile, onShowArchitecture }: { snapshotId: string; onOpenFile: (path: string, line?: number) => void; onShowArchitecture: () => void }) {
  const t = useTranslations("summary");
  const locale = useLocale() as "tr" | "en";
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/snapshots/${snapshotId}/summary`, { signal: controller.signal })
      .then(async (r) => setLoad(r.ok ? { kind: "ok", data: summaryResponse.parse(await r.json()) } : { kind: "error" }))
      .catch(() => !controller.signal.aborted && setLoad({ kind: "error" }));
    return () => controller.abort();
  }, [snapshotId]);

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

  const { data } = load;
  const a = data.analysis;
  const llm = a?.llm ?? null;
  const facts = a?.facts ?? null;
  const fileButton = (path: string, line?: number, label?: string) => (
    <button type="button" className="inline-flex min-h-6 items-center text-left font-mono text-xs text-accent hover:underline wrap-anywhere" dir="ltr" onClick={() => onOpenFile(path, line)} data-testid="summary-file">
      {label ?? (line ? `${path}:${line}` : path)}
    </button>
  );
  const sources = (paths: string[]) => (
    <span className="ml-1 inline-flex flex-wrap gap-x-2">
      {paths.map((p) => (
        <span key={p}>{fileButton(p)}</span>
      ))}
    </span>
  );

  return (
    <section className="flex flex-col gap-5" aria-label={t("label")} data-testid="summary">
      {(!llm || a?.attempt.outcome === "kept_previous") && (
        <p className="rounded-md border border-warning bg-surface px-3 py-2 text-sm" data-testid="summary-notice">
          {!a || a.attempt.outcome === "no_llm" ? t("noLlm") : a.attempt.outcome === "kept_previous" ? t("keptPrevious") : t("fallback")}
        </p>
      )}

      {llm && (
        <div className="flex flex-col gap-3">
          <div>
            <h2 className="text-lg font-semibold">{t("purpose")}</h2>
            <p className="mt-1" data-testid="summary-purpose">
              <InlineCode text={llm.purpose[locale]} />
            </p>
            <p className="mt-1 text-xs text-muted">
              {t("sources")}:{sources(llm.purpose.sources)}
            </p>
          </div>
          {llm.highlights.length > 0 && (
            <div>
              <h2 className="text-lg font-semibold">{t("highlights")}</h2>
              <ul className="mt-1 flex list-disc flex-col gap-1.5 pl-5">
                {llm.highlights.map((h, i) => (
                  <li key={i}>
                    <InlineCode text={h[locale]} /> <span className="text-xs text-muted">({sources(h.sources)})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-muted" data-testid="summary-model">
            {t("generatedBy", { model: llm.model })}
          </p>
        </div>
      )}

      {llm && llm.readingOrder.length > 0 && (
        <div>
          <h2 className="text-lg font-semibold">{t("readingOrder")}</h2>
          <ol className="mt-1 flex list-decimal flex-col gap-1.5 pl-5" data-testid="reading-order">
            {llm.readingOrder.map((r) => (
              <li key={r.path}>
                {fileButton(r.path)} <span className="text-sm">— <InlineCode text={r.reason[locale]} /></span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <h2 className="text-lg font-semibold">{t("technologies")}</h2>
          {!facts || facts.technologies.length === 0 ? (
            <p className="text-sm text-muted">{t("noTechnologies")}</p>
          ) : (
            <dl className="mt-1 flex flex-col gap-2 text-sm" data-testid="technologies">
              {TECH_CATEGORIES.map((cat) => {
                const items = facts.technologies.filter((x) => x.category === cat);
                if (!items.length) return null;
                return (
                  <div key={cat}>
                    <dt className="font-medium">{t(`category.${cat}`)}</dt>
                    <dd className="flex flex-wrap gap-x-3 gap-y-0.5">
                      {items.map((x) => (
                        <TechItem key={x.name} tech={x} onOpenFile={onOpenFile} />
                      ))}
                    </dd>
                  </div>
                );
              })}
              {facts.otherDevDependencies > 0 && <p className="text-xs text-muted">{t("otherDev", { count: facts.otherDevDependencies })}</p>}
            </dl>
          )}
        </div>

        <div>
          <h2 className="text-lg font-semibold">{t("entryPoints")}</h2>
          {!facts || facts.entryPoints.length === 0 ? (
            <p className="text-sm text-muted">{t("noEntryPoints")}</p>
          ) : (
            <ul className="mt-1 flex flex-col gap-1.5 text-sm" data-testid="entry-points">
              {facts.entryPoints.map((e) => (
                <li key={`${e.label}|${e.declared}`} className="flex flex-col">
                  <span>
                    <span className="font-medium">{e.label}</span>: {e.path ? fileButton(e.path) : <span className="font-mono text-xs" dir="ltr">{e.declared}</span>}
                    {!e.path && <span className="text-xs text-muted"> — {t("entryMissing")}</span>}
                  </span>
                  <span className="text-xs text-muted">
                    {e.inferred && <>{t("entryInferred", { declared: e.declared })} · </>}
                    {fileButton(e.source.path, e.source.line, t("declaredIn", { path: e.source.path, line: e.source.line ?? 1 }))}
                  </span>
                </li>
              ))}
              {facts.entryPointsTotal > facts.entryPoints.length && <li className="text-xs text-muted">{t("entryMore", { count: facts.entryPointsTotal - facts.entryPoints.length })}</li>}
            </ul>
          )}
        </div>

        <div>
          <h2 className="text-lg font-semibold">{t("languages")}</h2>
          <ul className="mt-1 flex flex-col gap-1.5 text-sm" data-testid="languages">
            {(facts?.languages ?? []).slice(0, 8).map((l) => (
              <li key={l.language} className="flex flex-col gap-0.5">
                <span>
                  <span className="font-medium">{l.language}</span> <span className="text-muted">{t("languageLine", { files: l.files, share: l.share })}</span>
                </span>
                <span className="h-1.5 w-full overflow-hidden rounded bg-surface-raised" aria-hidden="true">
                  <span className="block h-full bg-accent" style={{ width: `${Math.max(1, l.share)}%` }} />
                </span>
              </li>
            ))}
          </ul>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 self-start text-sm">
          <dt className="font-medium">{t("license")}</dt>
          <dd data-testid="summary-license">
            {facts?.license ? (
              <>
                {facts.license.spdx} <span className="text-xs text-muted">({fileButton(facts.license.source.path, facts.license.source.line)})</span>
              </>
            ) : (
              (data.repository.licenseSpdx ?? t("noLicense"))
            )}
          </dd>
          <dt className="font-medium">{t("commit")}</dt>
          <dd className="font-mono text-xs" dir="ltr">
            {data.commitSha.slice(0, 12)}
          </dd>
          <dt className="font-medium">{t("modules")}</dt>
          <dd>
            <button type="button" className="text-accent hover:underline" onClick={onShowArchitecture}>
              {t("modulesLink", { count: data.moduleCount })}
            </button>
          </dd>
        </dl>
      </div>
    </section>
  );
}

function TechItem({ tech, onOpenFile }: { tech: Technology; onOpenFile: (p: string, l?: number) => void }) {
  return (
    <button type="button" className="hover:underline" title={`${tech.source.path}${tech.source.line ? `:${tech.source.line}` : ""}`} onClick={() => onOpenFile(tech.source.path, tech.source.line)}>
      {tech.name}
      {tech.version && (
        <span className="ml-1 font-mono text-xs text-muted" dir="ltr">
          {tech.version}
        </span>
      )}
    </button>
  );
}
