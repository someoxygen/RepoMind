import type { Locale } from "next-intl";
import { setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { snapshotIdParam } from "@/contracts/snapshots";
import { SnapshotStatusPanel } from "./snapshot-status";

export default async function SnapshotPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { locale, id } = await params;
  setRequestLocale(locale as Locale);
  if (!snapshotIdParam.safeParse({ id }).success) notFound();
  return <SnapshotStatusPanel id={id} />;
}
