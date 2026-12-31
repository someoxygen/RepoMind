import postgres from "postgres";
import { env } from "@/infrastructure/config";
import { MAX_TARGET_BYTES, PublishError, loadSavedSet, mb, publishDemo } from "./lib/demo-publish";

/**
 * pnpm demo:publish [--confirm] [--prune]
 *
 * Copies the ready demo snapshots of DATABASE_URL (local) and the approved saved
 * answers to NEON_DATABASE_URL. Dry run by default; --confirm writes in one
 * transaction; --prune also deletes other snapshots of the published repositories
 * in the target (data deletion: ask first). Never prints connection strings.
 */
const args = process.argv.slice(2);
const confirm = args.includes("--confirm");
const prune = args.includes("--prune");
const unknown = args.filter((a) => a !== "--confirm" && a !== "--prune");
if (unknown.length) {
  console.error(`unknown arguments: ${unknown.join(" ")}\nusage: pnpm demo:publish [--confirm] [--prune]`);
  process.exit(2);
}

const config = env();
if (!config.NEON_DATABASE_URL) {
  console.error("NEON_DATABASE_URL is not set in .env (the direct, non-pooled Neon connection string; see docs/deploy.md)");
  process.exit(2);
}

const source = postgres(config.DATABASE_URL, { max: 2, prepare: false, onnotice: () => {} });
const target = postgres(config.NEON_DATABASE_URL, { max: 1, prepare: false, onnotice: () => {}, ssl: "require" });
try {
  const result = await publishDemo({ source, target, sourceUrl: config.DATABASE_URL, targetUrl: config.NEON_DATABASE_URL, saved: loadSavedSet(), confirm, prune });
  const { plan } = result;
  console.log(confirm ? "demo:publish (writing)" : "demo:publish (dry run: nothing written; add --confirm to write)");
  for (const s of plan.snapshots) {
    const r = s.rows;
    console.log(
      `- ${s.repo} @ ${s.commitSha.slice(0, 12)}: ${s.action}${s.changed.length ? ` (${s.changed.join(", ")})` : ""}; ` +
        `${r.files} files, ${r.chunks} chunks, ${r.dependencies} imports, ${r.modules} modules, ${r.answers} saved answers; ` +
        `snapshot ${s.targetSnapshotId ?? s.sourceSnapshotId}; est. ${mb(s.estimatedBytes)}`,
    );
  }
  if (plan.unapproved.length) console.log(`saved answers not approved (left out): ${plan.unapproved.join(", ")}`);
  if (plan.pruneCandidates.length) {
    console.log(`other snapshots of these repositories in the target: ${plan.pruneCandidates.length}${prune ? (confirm ? " (deleted)" : " (would be deleted)") : " (kept; --prune deletes them)"}`);
    for (const p of plan.pruneCandidates) console.log(`  ${p.repo} @ ${p.commitSha.slice(0, 12)} ${p.snapshotId}`);
  }
  console.log(`target size: ${mb(plan.targetBytesBefore)} now, est. ${mb(plan.estimatedBytesAfter)} after (limit ${mb(MAX_TARGET_BYTES)})`);
  if (result.written) console.log(`written; target size now ${mb(result.targetBytesAfter ?? 0)}; pruned ${result.pruned}. A second run should show every snapshot unchanged.`);
} catch (error) {
  console.error(error instanceof PublishError ? `stopped: ${error.message}` : `failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await source.end({ timeout: 5 });
  await target.end({ timeout: 5 });
}
