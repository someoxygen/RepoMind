import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { cleanupSnapshots } from "@/modules/indexing";

/**
 * Lists (default) or deletes (--confirm) non-demo snapshots unused for N days.
 * Usage: pnpm db:cleanup [--days 30] [--confirm]
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const confirm = args.includes("--confirm");
  const daysArg = args.indexOf("--days");
  const days = daysArg === -1 ? 30 : Number(args[daysArg + 1]);
  if (!Number.isInteger(days) || days < 1) throw new Error("--days must be a positive integer");
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  try {
    const { candidates, deleted } = await cleanupSnapshots(handle.db, { days, confirm });
    for (const c of candidates) console.log(`${c.snapshotId}  ${c.owner}/${c.name}  last used ${c.lastUsedAt.toISOString()}`);
    console.log(confirm ? `deleted ${deleted} snapshot(s)` : `dry run: ${candidates.length} snapshot(s) would be deleted; re-run with --confirm to delete`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
