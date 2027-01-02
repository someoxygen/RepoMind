import type { Locale } from "next-intl";
import { useTranslations } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { Suspense, use } from "react";
import { DEMO_REPOSITORIES } from "@/modules/repository";
import { type CardView, DemoCards, DemoList } from "./demo-cards";
import { RepoUrlForm } from "./repo-url-form";

const CHECKING: CardView[] = DEMO_REPOSITORIES.map((d) => ({ ...d, state: "checking", snapshotId: null }));

export default function HomePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = use(params);
  setRequestLocale(locale as Locale);
  const t = useTranslations("home");

  return (
    <div className="flex flex-col gap-14">
      <section className="max-w-3xl">
        <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{t("tagline")}</h1>
        <p className="mt-4 text-lg text-muted text-pretty">{t("intro")}</p>
        <div className="mt-8">
          <RepoUrlForm />
        </div>
      </section>

      <section aria-labelledby="demos-title">
        <h2 id="demos-title" className="text-lg font-semibold">
          {t("demosTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted">{t("demosNote")}</p>
        {/* The page never waits for the database: the cards stream in when their state is known. */}
        <Suspense fallback={<DemoList cards={CHECKING} />}>
          <DemoCards />
        </Suspense>
      </section>

      <section aria-labelledby="how-title">
        <h2 id="how-title" className="text-lg font-semibold">
          {t("howTitle")}
        </h2>
        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
          {(["1", "2", "3"] as const).map((n) => (
            <li key={n} className="rounded-lg border border-border bg-surface p-4">
              <span className="font-mono text-xs text-accent">0{n}</span>
              <h3 className="mt-1 font-medium">{t(`step${n}Title`)}</h3>
              <p className="mt-1 text-sm text-muted">{t(`step${n}Body`)}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
