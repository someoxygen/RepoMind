import type { Locale } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { snapshotIdParam } from "@/contracts/snapshots";
import { SnapshotWorkspace } from "./workspace";

export default async function SnapshotPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale as Locale);
  if (!snapshotIdParam.safeParse({ id }).success) notFound();
  // useSearchParams (tab, file, L) needs a Suspense boundary.
  // The workspace fills the viewport from the first paint: its content loads after hydration, and without the
  // reserved height the footer is drawn at the bottom and then pushed down (CLS 0.18-0.22 on Summary/Architecture).
  return (
    <div className="min-h-[calc(100dvh-3.5rem)]">
      <Suspense>
        <SnapshotWorkspace id={id} />
      </Suspense>
    </div>
  );
}
