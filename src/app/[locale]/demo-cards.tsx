import { useTranslations } from "next-intl";
import { connection } from "next/server";
import { deps } from "@/app/api/_lib/http";
import { AlertIcon, CheckIcon, CircleIcon } from "@/components/icons";
import { Link } from "@/i18n/navigation";
import { createLogger } from "@/infrastructure/logger";
import { type DemoCard, demoCards } from "@/modules/reads";

export type CardView = Omit<DemoCard, "state"> & { state: DemoCard["state"] | "checking" };

const ICONS = { ready: CheckIcon, indexing: CircleIcon, failed: AlertIcon, missing: CircleIcon, unknown: AlertIcon, checking: CircleIcon } as const;

/** Reads the state of the demo repositories (from memory on the live site). */
export async function DemoCards() {
  // Request time only: a build has no database settings.
  await connection();
  const { config, reads } = deps();
  const cards = await demoCards(reads, {
    onError: (error) => createLogger(config.LOG_LEVEL, { page: "home" }).warn("demo cards without state", { error: error instanceof Error ? error.name : "unknown" }),
  });
  return <DemoList cards={cards} />;
}

/** Only a demo with a ready snapshot is a link; the link covers the whole card and is named by its visible text. */
export function DemoList({ cards }: { cards: CardView[] }) {
  const t = useTranslations("home");
  const box = "flex h-full flex-col gap-2 rounded-lg border border-border bg-surface p-4";
  return (
    <ul className="mt-4 grid gap-3 sm:grid-cols-3">
      {cards.map((card) => {
        const Icon = ICONS[card.state];
        const body = (
          <>
            <span className="font-mono text-sm wrap-anywhere">
              {card.owner}/<strong className="font-semibold">{card.name}</strong>
            </span>{" "}
            <span className="text-sm text-muted">{card.language}</span>{" "}
            <span className="mt-auto inline-flex w-fit items-center gap-1.5 rounded border border-border px-2 py-0.5 text-xs text-muted">
              <Icon width={10} height={10} className={card.state === "ready" ? "text-success" : undefined} />
              {t(`demoStatus.${card.state}`)}
            </span>
          </>
        );
        return (
          <li key={`${card.owner}/${card.name}`} data-testid="demo-card" data-state={card.state}>
            {card.snapshotId ? (
              <Link href={`/snapshots/${card.snapshotId}`} prefetch={false} className={`${box} hover:border-accent`}>
                {body}
              </Link>
            ) : (
              <div className={box}>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
