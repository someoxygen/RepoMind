import { sql } from "drizzle-orm";
import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";

/**
 * Picks N random chunks of ready snapshots and checks that each chunk is
 * exactly lines start..end of the original file, fetched independently from
 * raw.githubusercontent.com at the same commit (CRLF compared as LF).
 * Usage: pnpm verify:chunks [N=20]
 */
async function main(): Promise<void> {
  const n = Number(process.argv[2] ?? 20);
  const config = env();
  const handle = createDb(config.DATABASE_URL, { max: 1 });
  try {
    const rows = await handle.db.execute<{ owner: string; name: string; sha: string; path: string; start_line: number; end_line: number; content: string; symbol: string | null }>(sql`
      SELECT r.owner, r.name, s.commit_sha AS sha, f.path, c.start_line, c.end_line, c.content, c.symbol_name AS symbol
        FROM chunks c JOIN files f ON f.id = c.file_id JOIN snapshots s ON s.id = c.snapshot_id JOIN repositories r ON r.id = s.repository_id
       WHERE s.status = 'ready' AND r.is_demo ${process.env.VERIFY_PATH ? sql`AND f.path = ${process.env.VERIFY_PATH}` : sql``} ORDER BY random() LIMIT ${n}`);
    let ok = 0;
    for (const r of rows) {
      const url = `https://raw.githubusercontent.com/${r.owner}/${r.name}/${r.sha}/${r.path.split("/").map(encodeURIComponent).join("/")}`;
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
      const source = (await res.text()).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
      const lines = source.split("\n");
      // Chunk convention: lines start..end joined by "\n", no newline after the last line.
      const expected = lines.slice(r.start_line - 1, r.end_line).join("\n");
      const match = res.ok && r.end_line <= lines.length && expected === r.content;
      if (match) ok++;
      let why = "";
      if (!match) {
        let i = 0;
        while (i < expected.length && expected[i] === r.content[i]) i++;
        why = ` (HTTP ${res.status}, source lines ${lines.length}, first difference at char ${i}: ${JSON.stringify(expected.slice(i, i + 15))} vs ${JSON.stringify(r.content.slice(i, i + 15))})`;
      }
      console.log(`${match ? "OK  " : "FAIL"} ${r.owner}/${r.name} ${r.path}:${r.start_line}-${r.end_line} ${r.symbol ?? ""}${why}`);
    }
    console.log(`${ok}/${rows.length} chunks match the source at their commit`);
    if (ok !== rows.length) process.exitCode = 1;
  } finally {
    await handle.close();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
