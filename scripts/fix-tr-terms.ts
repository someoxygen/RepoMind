import { sql } from "drizzle-orm";
import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { fixTurkishDeep } from "@/modules/architecture";

/**
 * Applies the Turkish term list (src/modules/architecture/tr-terms.ts) to the
 * stored analyses: snapshot summary/analysis and module names/descriptions
 * (only `tr` texts; code in backticks stays). New analyses get the same fix in
 * validation. Also applies reviewed one-off corrections that a blind rule
 * cannot make (axios: dispatchRequest is "istek gönderimi", not routing).
 * Dry run by default; writes only with --apply.
 * Usage: pnpm analysis:tr-terms [--apply]
 */
const ONE_OFF: { repo: string; from: string; to: string }[] = [
  { repo: "axios/axios", from: "İstek yönlendirme ve çekirdek işleyiş", to: "İstek gönderimi ve çekirdek işleyiş" },
  { repo: "axios/axios", from: "İsteklerin ve yanıtların araya girmesini (interceptor), dönüşümünü", to: "İsteklerin ve yanıtların interceptor'larla işlenmesini, dönüşümünü" },
];

function oneOff<T>(value: T, repo: string): T {
  let text = JSON.stringify(value);
  for (const f of ONE_OFF.filter((x) => x.repo === repo)) text = text.split(f.from).join(f.to);
  return JSON.parse(text) as T;
}

/** Turkish strings that differ, for the dry-run listing. */
function diffs(before: unknown, after: unknown, path = ""): string[] {
  if (typeof before === "string") return before === after ? [] : [`${path}\n    - ${before}\n    + ${after as string}`];
  if (before && typeof before === "object") return Object.keys(before).flatMap((k) => diffs((before as Record<string, unknown>)[k], (after as Record<string, unknown>)[k], `${path}.${k}`));
  return [];
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  const { db } = handle;
  let changed = 0;
  try {
    const snaps = await db.execute<{ id: string; repo: string; summary: unknown; analysis: unknown }>(sql`
      SELECT s.id, r.owner || '/' || r.name AS repo, s.summary, s.analysis FROM snapshots s JOIN repositories r ON r.id = s.repository_id
       WHERE s.summary IS NOT NULL OR s.analysis IS NOT NULL ORDER BY r.owner, r.name`);
    for (const s of snaps) {
      const summary = oneOff(fixTurkishDeep(s.summary), s.repo);
      const analysis = oneOff(fixTurkishDeep(s.analysis), s.repo);
      const d = [...diffs(s.summary, summary, "summary"), ...diffs(s.analysis, analysis, "analysis")];
      const mods = await db.execute<{ id: string; slug: string; name: unknown; description: unknown }>(sql`SELECT id, slug, name, description FROM modules WHERE snapshot_id = ${s.id}`);
      const modFixes = mods.flatMap((m) => {
        const name = oneOff(fixTurkishDeep(m.name), s.repo);
        const description = oneOff(fixTurkishDeep(m.description), s.repo);
        const md = [...diffs(m.name, name, `module ${m.slug}.name`), ...diffs(m.description, description, `module ${m.slug}.description`)];
        return md.length ? [{ id: m.id, name, description, md }] : [];
      });
      if (!d.length && !modFixes.length) continue;
      console.log(`${s.repo} ${s.id}`);
      for (const line of [...d, ...modFixes.flatMap((m) => m.md)]) console.log(`  ${line}`);
      changed += d.length + modFixes.reduce((n, m) => n + m.md.length, 0);
      if (!apply) continue;
      await db.transaction(async (tx) => {
        if (d.length) await tx.execute(sql`UPDATE snapshots SET summary = ${JSON.stringify(summary)}::jsonb, analysis = ${JSON.stringify(analysis)}::jsonb WHERE id = ${s.id}`);
        for (const m of modFixes) await tx.execute(sql`UPDATE modules SET name = ${JSON.stringify(m.name)}::jsonb, description = ${JSON.stringify(m.description)}::jsonb WHERE id = ${m.id}`);
      });
    }
    console.log(`${changed} Turkish texts ${apply ? "updated" : "would change (dry run; --apply writes)"}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
