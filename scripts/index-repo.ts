import { env, resolveProviders } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { enqueueSnapshot, indexVersion } from "@/modules/indexing";
import { DEMO_REPOSITORIES, parseGitHubUrl } from "@/modules/repository";

/**
 * Local operator command: pins a public repository to its current commit and
 * enqueues it for the local worker. Demo repositories are marked as demo.
 * Usage: pnpm index:repo https://github.com/axios/axios   (then run `pnpm worker`)
 */
async function main(): Promise<void> {
  const config = env();
  const ref = parseGitHubUrl(process.argv[2] ?? "");
  if (!ref) throw new Error("usage: pnpm index:repo <github url>");
  const providers = resolveProviders(config);
  const meta = await providers.repositories.getMetadata(ref.owner, ref.name);
  const isDemo = DEMO_REPOSITORIES.some((d) => d.owner.toLowerCase() === meta.owner.toLowerCase() && d.name.toLowerCase() === meta.name.toLowerCase());
  const handle = createDb(config.DATABASE_URL, { max: 1 });
  try {
    const { snapshotId, jobId } = await enqueueSnapshot(handle.db, {
      owner: meta.owner,
      name: meta.name,
      description: meta.description,
      commitSha: meta.commitSha,
      indexVersion: indexVersion(providers.embeddings),
      isDemo,
    });
    const base = config.PUBLIC_BASE_URL ?? "http://localhost:3000";
    console.log(JSON.stringify({ repo: `${meta.owner}/${meta.name}`, commit: meta.commitSha, embeddings: providers.choice.embedding, isDemo, snapshotId, jobId, url: `${base}/en/snapshots/${snapshotId}` }));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
