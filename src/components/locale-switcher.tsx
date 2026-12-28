"use client";

import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Link, usePathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";

/** Language links. Switching keeps the current page and query (tab, file, lines). */
export function LocaleSwitcher({ idPrefix }: { idPrefix: string }) {
  return (
    <Suspense fallback={<LocaleLinks idPrefix={idPrefix} query={undefined} />}>
      <LocaleLinksWithQuery idPrefix={idPrefix} />
    </Suspense>
  );
}

function LocaleLinksWithQuery({ idPrefix }: { idPrefix: string }) {
  const params = useSearchParams();
  return <LocaleLinks idPrefix={idPrefix} query={Object.fromEntries(params.entries())} />;
}

function LocaleLinks({ idPrefix, query }: { idPrefix: string; query: Record<string, string> | undefined }) {
  const t = useTranslations("locale");
  const active = useLocale();
  const pathname = usePathname();

  return (
    <nav aria-labelledby={`${idPrefix}-locale-label`}>
      <span id={`${idPrefix}-locale-label`} className="sr-only">
        {t("label")}
      </span>
      <ul className="inline-flex rounded-md border border-border bg-surface p-0.5">
        {routing.locales.map((locale) => {
          const isActive = locale === active;
          return (
            <li key={locale}>
              <Link
                href={query ? { pathname, query } : pathname}
                locale={locale}
                lang={locale}
                hrefLang={locale}
                aria-current={isActive ? "true" : undefined}
                data-locale-option={locale}
                className={`inline-flex min-h-9 min-w-10 items-center justify-center rounded px-2.5 font-mono text-sm transition-colors ${
                  isActive ? "bg-surface-raised font-semibold text-text" : "text-muted hover:text-text"
                }`}
              >
                {/* The accessible name starts with the visible text (WCAG 2.5.3): "TR Türkçe". */}
                {locale.toUpperCase()}
                <span className="sr-only"> {t(locale)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
