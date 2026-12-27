import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { env } from "@/infrastructure/config";
import { type Database, createDb } from "@/infrastructure/db";
import { getArchitecture, importStatementEnd } from "@/modules/architecture";

/**
 * Stage 4 acceptance (steps 15-16), on the demo snapshots in the dev DB:
 *  1. every module edge is the sum of file-level imports, and every one of
 *     those imports is traced to its line: the stored file's line contains
 *     the import specifier;
 *  2. a seeded random sample of imports is compared with the same file at the
 *     same commit on GitHub (raw.githubusercontent.com, public, no token);
 *  3. each file is in at most one module; files in no module are listed.
 *
 * Usage: pnpm verify:architecture [--sample 20] [--seed 4] [--offline]
 * Writes docs/stage-4/verify-architecture.md.
 */
const REPOS = ["axios/axios", "honojs/hono", "scrapy/scrapy"];

interface ImportRow {
  repo: string;
  sha: string;
  source: string;
  line: number;
  specifier: string;
  target: string;
  type_only: boolean;
  from_module: string;
  to_module: string;
  text: string | null;
  /** The recorded line and up to 59 more (for multi-line statements). */
  head: string | null;
}

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(name);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
}

/** mulberry32: small seeded PRNG so the sample is reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The statement that starts on the recorded line names the specifier: on that
 * line, or on a later line of the same multi-line statement (`} from './x'`).
 * Python `from .x import y` is stored as ".x"; `import a.b` as "a.b".
 */
const traced = (head: string | null, specifier: string) => !!head && importStatementEnd(head.split("\n"), 1, specifier) !== null;

async function snapshotsOf(db: Database) {
  return db.execute<{ id: string; repo: string; sha: string }>(sql`
    SELECT DISTINCT ON (r.owner, r.name) s.id, r.owner || '/' || r.name AS repo, s.commit_sha AS sha
      FROM snapshots s JOIN repositories r ON r.id = s.repository_id
     WHERE s.status = 'ready' AND s.index_version LIKE 'v1|cloudflare:%' AND (r.owner || '/' || r.name) IN (${sql.join(REPOS.map((r) => sql`${r}`), sql`, `)})
     ORDER BY r.owner, r.name, s.created_at DESC`);
}

async function main() {
  const sample = arg("--sample", 20);
  const seed = arg("--seed", 4);
  const offline = process.argv.includes("--offline");
  const handle = createDb(env().DATABASE_URL, { max: 2 });
  const out: string[] = ["# Aşama 4 — mimari doğrulama", "", `Komut: \`pnpm verify:architecture --sample ${sample} --seed ${seed}\` · ${new Date().toISOString()}`, ""];
  const all: ImportRow[] = [];
  let failures = 0;
  try {
    const snaps = await snapshotsOf(handle.db);
    out.push("## 1. Modül kenarları → import satırları", "", "| Repo | Commit | Modül | Kenar | Kenarlardaki import | Satıra izlenen | Kenar toplamı = satır sayısı | Tip-only |", "|---|---|---|---|---|---|---|---|");
    for (const s of snaps) {
      const arch = await getArchitecture(handle.db, s.id);
      const rows = await handle.db.execute<Omit<ImportRow, "repo" | "sha">>(sql`
        SELECT sf.path AS source, d.import_line AS line, d.specifier, tf.path AS target, d.type_only, ma.slug AS from_module, mb.slug AS to_module,
               split_part(sf.content, E'\n', d.import_line) AS text,
               array_to_string((string_to_array(sf.content, E'\n'))[d.import_line : d.import_line + 59], E'\n') AS head
          FROM file_dependencies d
          JOIN files sf ON sf.id = d.source_file_id
          JOIN files tf ON tf.id = d.target_file_id
          JOIN module_files fa ON fa.file_id = sf.id JOIN modules ma ON ma.id = fa.module_id
          JOIN module_files fb ON fb.file_id = tf.id JOIN modules mb ON mb.id = fb.module_id
         WHERE d.snapshot_id = ${s.id} AND ma.id <> mb.id`);
      const byEdge = new Map<string, number>();
      let ok = 0;
      for (const r of rows) {
        byEdge.set(`${r.from_module}>${r.to_module}`, (byEdge.get(`${r.from_module}>${r.to_module}`) ?? 0) + 1);
        if (traced(r.head, r.specifier)) ok++;
        else {
          failures++;
          console.error(`untraced: ${s.repo} ${r.source}:${r.line} ${r.specifier}`);
        }
        all.push({ ...r, repo: s.repo, sha: s.sha });
      }
      const sumsMatch = arch.edges.every((e) => byEdge.get(`${e.from}>${e.to}`) === e.count) && byEdge.size === arch.edges.length;
      if (!sumsMatch) failures++;
      const typeOnly = rows.filter((r) => r.type_only).length;
      out.push(`| ${s.repo} | \`${s.sha.slice(0, 12)}\` | ${arch.modules.length} | ${arch.edges.length} | ${rows.length} | ${ok}/${rows.length} | ${sumsMatch ? "evet" : "**hayır**"} | ${typeOnly} |`);
    }

    out.push("", "## 2. Dosya başına modül ve modülsüz dosyalar", "", "| Repo | Birden çok modülde dosya | Modülsüz kod dosyası (TS/JS/Python) | Modülsüz diğer dosyalar (tür: sayı) |", "|---|---|---|---|");
    const unassignedLists: string[] = [];
    for (const s of snaps) {
      const [dup] = await handle.db.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM (SELECT mf.file_id FROM module_files mf JOIN files f ON f.id = mf.file_id WHERE f.snapshot_id = ${s.id} GROUP BY mf.file_id HAVING count(*) > 1) x`);
      const loose = await handle.db.execute<{ path: string; kind: string | null; language: string | null }>(sql`
        SELECT f.path, f.kind, f.language FROM files f
         WHERE f.snapshot_id = ${s.id} AND NOT EXISTS (SELECT 1 FROM module_files mf WHERE mf.file_id = f.id) ORDER BY f.path`);
      const code = loose.filter((f) => ["typescript", "tsx", "javascript", "python"].includes(f.language ?? ""));
      const byKind = new Map<string, number>();
      for (const f of loose) if (!code.includes(f)) byKind.set(f.kind ?? "other", (byKind.get(f.kind ?? "other") ?? 0) + 1);
      if (dup!.n > 0 || code.length > 0) failures++;
      out.push(`| ${s.repo} | ${dup!.n} | ${code.length} | ${[...byKind].map(([k, n]) => `${k}: ${n}`).join(", ")} |`);
      unassignedLists.push(`<details><summary>${s.repo}: modülsüz ${loose.length} dosya</summary>\n\n${loose.map((f) => `- \`${f.path}\` (${f.kind ?? "?"}, ${f.language ?? "?"})`).join("\n")}\n\n</details>`);
    }
    out.push("", "Modüller yalnızca kod dosyalarını (TypeScript, TSX, JavaScript, Python) içerir; belgeler, yapılandırma ve veri dosyaları tasarım gereği modülsüzdür.", "", ...unassignedLists);

    // 3. Random imports vs GitHub at the same commit.
    const pick = rng(seed);
    const pool = [...all];
    const chosen: ImportRow[] = [];
    while (chosen.length < Math.min(sample, pool.length)) chosen.push(pool.splice(Math.floor(pick() * pool.length), 1)[0]!);
    out.push("", `## 3. GitHub ile karşılaştırma (${chosen.length} rastgele import, tohum ${seed})`, "", "| # | Repo | Satır | Import | Hedef | Kenar | GitHub'daki satır aynı | Belirteç satırda |", "|---|---|---|---|---|---|---|---|");
    const raw = new Map<string, string[] | null>();
    for (const [i, r] of chosen.entries()) {
      const url = `https://raw.githubusercontent.com/${r.repo}/${r.sha}/${r.source.split("/").map(encodeURIComponent).join("/")}`;
      let lines = raw.get(url);
      if (lines === undefined && !offline) {
        const res = await fetch(url, { headers: { "user-agent": "repomind-verify" } });
        lines = res.ok ? (await res.text()).replace(/\r\n/g, "\n").split("\n") : null;
        raw.set(url, lines);
      }
      // Compare the whole statement (first line .. line naming the specifier) with GitHub.
      const local = (r.head ?? "").split("\n");
      const end = importStatementEnd(local, 1, r.specifier) ?? 1;
      const remoteSpan = lines ? lines.slice(r.line - 1, r.line - 1 + end) : undefined;
      const same = offline ? null : remoteSpan !== undefined && remoteSpan.join("\n") === local.slice(0, end).join("\n");
      const has = remoteSpan !== undefined && importStatementEnd(remoteSpan, 1, r.specifier) !== null;
      if (!offline && (!same || !has)) failures++;
      const blob = `https://github.com/${r.repo}/blob/${r.sha}/${r.source}#L${r.line}${end > 1 ? `-L${r.line + end - 1}` : ""}`;
      out.push(`| ${i + 1} | ${r.repo} | [\`${r.source}:${r.line}${end > 1 ? `-${r.line + end - 1}` : ""}\`](${blob}) | \`${r.specifier}\` | \`${r.target}\` | ${r.from_module} → ${r.to_module}${r.type_only ? " (tip)" : ""} | ${same === null ? "çevrimdışı" : same ? "evet" : "**hayır**"} | ${offline ? "-" : has ? "evet" : "**hayır**"} |`);
    }
    out.push("", failures === 0 ? "**Sonuç: tüm denetimler geçti.**" : `**Sonuç: ${failures} denetim başarısız.**`, "");
    writeFileSync("docs/stage-4/verify-architecture.md", out.join("\n"));
    console.log(JSON.stringify({ snapshots: snaps.length, imports: all.length, sample: chosen.length, failures }));
    if (failures) process.exitCode = 1;
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
