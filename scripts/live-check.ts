/**
 * pnpm live:check [--url https://<live host>]
 *
 * Stage 6: the database check that /api/health deliberately does not do (a
 * probe every few seconds would keep Neon awake). Run by hand, from this
 * machine: read-only queries against NEON_DATABASE_URL (.env, never printed),
 * and with --url a few read-only requests to the live site. Wakes Neon once.
 */
import postgres from "postgres";
import { env } from "@/infrastructure/config";
import { DEMO_REPOSITORIES } from "@/modules/repository";

const args = process.argv.slice(2);
const urlIndex = args.indexOf("--url");
const siteUrl = urlIndex >= 0 ? args[urlIndex + 1] : undefined;
if (args.some((a, i) => a !== "--url" && i !== urlIndex + 1) || (urlIndex >= 0 && !siteUrl?.startsWith("https://"))) {
  console.error("usage: pnpm live:check [--url https://<live host>]");
  process.exit(2);
}

const config = env();
if (!config.NEON_DATABASE_URL) {
  console.error("NEON_DATABASE_URL is not set in .env");
  process.exit(2);
}

let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};

const sql = postgres(config.NEON_DATABASE_URL, { max: 1, prepare: false, onnotice: () => {}, ssl: "require", connect_timeout: 15 });
const demoIds: string[] = [];
try {
  const t = Date.now();
  await sql`SET default_transaction_read_only = on`;
  const [{ migrations } = { migrations: 0 }] = await sql<{ migrations: number }[]>`SELECT count(*)::int AS migrations FROM drizzle.__drizzle_migrations`;
  console.log(`connected in ${Date.now() - t} ms (includes waking Neon if it was asleep)`);
  check(migrations > 0, `${migrations} migrations applied`);
  for (const d of DEMO_REPOSITORIES) {
    const [row] = await sql<{ id: string; files: number; chunks: number; missing: number; questions: number; reviewed: number }[]>`
      SELECT s.id,
             (SELECT count(*)::int FROM files f WHERE f.snapshot_id = s.id) AS files,
             (SELECT count(*)::int FROM chunks c WHERE c.snapshot_id = s.id) AS chunks,
             (SELECT count(*)::int FROM chunks c WHERE c.snapshot_id = s.id AND (c.embedding IS NULL OR c.search_tsv IS NULL)) AS missing,
             (SELECT count(*)::int FROM demo_questions q WHERE q.snapshot_id = s.id) AS questions,
             (SELECT count(*)::int FROM demo_questions q WHERE q.snapshot_id = s.id AND q.answer_origin = 'reviewed') AS reviewed
        FROM repositories r JOIN snapshots s ON s.repository_id = r.id
       WHERE lower(r.owner) = lower(${d.owner}) AND lower(r.name) = lower(${d.name}) AND r.is_demo AND s.status = 'ready'
       ORDER BY s.ready_at DESC NULLS LAST LIMIT 1`;
    if (!row) {
      check(false, `${d.owner}/${d.name}: no ready demo snapshot`);
      continue;
    }
    demoIds.push(row.id);
    check(row.chunks > 0 && row.missing === 0 && row.questions > 0, `${d.owner}/${d.name} ${row.id}: ${row.files} files, ${row.chunks} chunks (${row.missing} without embedding/tsv), ${row.questions} saved answers (${row.reviewed} reviewed)`);
  }
  const [{ bytes } = { bytes: "0" }] = await sql<{ bytes: string }[]>`SELECT pg_database_size(current_database())::text AS bytes`;
  const mb = Number(bytes) / 1024 / 1024;
  check(mb < 700, `database size ${mb.toFixed(1)} MB (Neon Free limit 700 MB)`);
} finally {
  await sql.end();
}

if (siteUrl) {
  const base = siteUrl.replace(/\/$/, "");
  const get = async (path: string) => {
    const t = Date.now();
    const r = await fetch(base + path, { signal: AbortSignal.timeout(30_000) });
    const body = await r.text();
    return { status: r.status, ms: Date.now() - t, headers: r.headers, body };
  };
  const health = await get("/api/health");
  check(health.status === 200, `/api/health ${health.status} (${health.ms} ms)`);
  check(Boolean(health.headers.get("strict-transport-security")), "HSTS header present");
  for (const path of ["/tr", "/en", ...demoIds.flatMap((id) => [`/tr/snapshots/${id}`, `/api/snapshots/${id}`, `/api/snapshots/${id}/summary`, `/api/snapshots/${id}/architecture`, `/api/snapshots/${id}/questions`])]) {
    const r = await get(path);
    check(r.status === 200, `${path} ${r.status} (${r.ms} ms)`);
    if (path === "/tr" || path === "/en") check(demoIds.every((id) => r.body.includes(`href="${path}/snapshots/${id}"`)), `${path} links every demo snapshot`);
  }
  // Live answers stay off until a country source exists.
  const ask = await fetch(`${base}/api/snapshots/${demoIds[0] ?? "00000000-0000-4000-8000-000000000000"}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question: "live check" }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await ask.json().catch(() => ({}))) as { code?: string };
  check(ask.status === 403 && body.code === "LIVE_ASK_DISABLED", `ask refused with LIVE_ASK_DISABLED (${ask.status})`);
}

console.log(failed === 0 ? "live check passed" : `live check FAILED (${failed})`);
process.exit(failed === 0 ? 0 : 1);
