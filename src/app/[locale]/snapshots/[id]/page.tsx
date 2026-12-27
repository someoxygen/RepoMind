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
  return (
    <Suspense>
      <SnapshotWorkspace id={id} />
    </Suspense>
  );
}
