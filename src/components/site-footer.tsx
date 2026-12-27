import { getTranslations } from "next-intl/server";

export async function SiteFooter() {
  const t = await getTranslations("footer");
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-4 py-6 text-sm text-muted">
        <p data-testid="footer-notice">
          {t("notice")}{" "}
          <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noopener noreferrer" className="underline">
            {t("geminiTerms")}
          </a>
        </p>
        <div className="flex flex-col gap-1 sm:flex-row sm:justify-between">
          <p>{t("portfolio")}</p>
          <p>{t("affiliation")}</p>
        </div>
      </div>
    </footer>
  );
}
