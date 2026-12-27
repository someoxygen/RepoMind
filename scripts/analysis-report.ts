import { writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { type RepoAnalysis, repoAnalysis } from "@/contracts/architecture";
import { env } from "@/infrastructure/config";
import { createDb } from "@/infrastructure/db";
import { getArchitecture } from "@/modules/architecture";

/**
 * Stage 4 review file (step 17-18): for each analysed snapshot, the summary,
 * highlights, reading order, module names and descriptions in Turkish and
 * English side by side, each with its source files linked at the snapshot
 * commit; the deterministic facts with their manifest lines; and every LLM
 * call (model, duration, tokens, fallbacks). No network, no LLM.
 *
 * Usage: pnpm analysis:report [--out docs/stage-4/review-analysis.md] [owner/name ...]
 */
const DEFAULT_REPOS = ["repomind-fixture/sample-repo", "axios/axios", "honojs/hono", "scrapy/scrapy", "repomind-fixture/injection-repo"];

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

async function main() {
  const outIdx = process.argv.indexOf("--out");
  const out = outIdx > 0 ? process.argv[outIdx + 1]! : "docs/stage-4/review-analysis.md";
  const repos = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--out");
  const wanted = repos.length ? repos : DEFAULT_REPOS;
  const handle = createDb(env().DATABASE_URL, { max: 1 });
  const md: string[] = [
    "# Aşama 4 — repo analizi inceleme dosyası",
    "",
    "Her depo için: amaç ve öne çıkanlar, okuma sırası, modül adları ve açıklamaları TR/EN yan yana; her iddianın kaynak dosyaları anlık görüntünün commit'ine sabitlenmiş GitHub bağlantılarıyla. Ardından deterministik bilgiler (bildirim dosyasındaki satırlarıyla) ve LLM çağrıları.",
    "",
    "Modüller ve kenarlar deterministiktir (klasör gruplaması + import grafiği); model yalnızca adları, açıklamaları, özeti, okuma sırasını ve en fazla 8 dosya taşıma önerisini yazar. Çıktı Zod ve dosya yolu denetiminden geçer.",
    "",
  ];
  const totals = { calls: 0, valid: 0, input: 0, output: 0, thought: 0, ms: 0, byModel: new Map<string, number>() };
  try {
    for (const repo of wanted) {
      const [owner, name] = repo.split("/");
      const [s] = await handle.db.execute<{ id: string; sha: string; analysis: unknown; description: string | null }>(sql`
        SELECT s.id, s.commit_sha AS sha, s.analysis, r.description FROM snapshots s JOIN repositories r ON r.id = s.repository_id
         WHERE r.owner = ${owner} AND r.name = ${name} AND s.status = 'ready' AND s.analysis IS NOT NULL AND s.index_version LIKE 'v1|cloudflare:%'
         ORDER BY s.created_at DESC LIMIT 1`);
      const fallback = s
        ? null
        : (
            await handle.db.execute<{ id: string; sha: string; analysis: unknown; description: string | null }>(sql`
        SELECT s.id, s.commit_sha AS sha, s.analysis, r.description FROM snapshots s JOIN repositories r ON r.id = s.repository_id
         WHERE r.owner = ${owner} AND r.name = ${name} AND s.status = 'ready' AND s.analysis IS NOT NULL ORDER BY s.created_at DESC LIMIT 1`)
          )[0];
      const snap = s ?? fallback;
      if (!snap) {
        md.push(`## ${repo}`, "", "_Analiz yok._", "");
        continue;
      }
      const parsed = repoAnalysis.safeParse(snap.analysis);
      if (!parsed.success) {
        md.push(`## ${repo}`, "", "_Analiz biçimi geçersiz._", "");
        continue;
      }
      const a: RepoAnalysis = parsed.data;
      const isGithub = !owner!.startsWith("repomind-fixture");
      const link = (path: string, line?: number, end?: number) =>
        isGithub ? `[\`${path}${line ? `:${line}${end && end > line ? `-${end}` : ""}` : ""}\`](https://github.com/${repo}/blob/${snap.sha}/${path.split("/").map(encodeURIComponent).join("/")}${line ? `#L${line}${end && end > line ? `-L${end}` : ""}` : ""})` : `\`${path}${line ? `:${line}` : ""}\``;
      const arch = await getArchitecture(handle.db, snap.id);

      md.push(`## ${repo}`, "", `Snapshot \`${snap.id}\` · commit \`${snap.sha.slice(0, 12)}\` · analiz \`${a.version}\` · sonuç **${a.attempt.outcome}**${a.llm ? ` · model **${a.llm.model}** (${a.llm.prompt})` : ""}`, "");
      if (a.llm) {
        md.push("### Amaç ve öne çıkanlar", "", "| | Türkçe | English | Kaynaklar |", "|---|---|---|---|");
        md.push(`| Amaç | ${cell(a.llm.purpose.tr)} | ${cell(a.llm.purpose.en)} | ${a.llm.purpose.sources.map((p) => link(p)).join("<br>")} |`);
        a.llm.highlights.forEach((h, i) => md.push(`| Öne çıkan ${i + 1} | ${cell(h.tr)} | ${cell(h.en)} | ${h.sources.map((p) => link(p)).join("<br>")} |`));
        md.push("", "### Okuma sırası", "", "| # | Dosya | Gerekçe (TR) | Reason (EN) |", "|---|---|---|---|");
        a.llm.readingOrder.forEach((r, i) => md.push(`| ${i + 1} | ${link(r.path)} | ${cell(r.reason.tr)} | ${cell(r.reason.en)} |`));
        if (a.llm.movesApplied.length) md.push("", "Uygulanan dosya taşımaları: " + a.llm.movesApplied.map((m) => `${link(m.file)} ${m.from} → ${m.to} (${cell(m.reason)})`).join("; "));
        if (a.llm.dropped.length) md.push("", "Doğrulamada atılanlar: " + a.llm.dropped.map(cell).join("; "));
      }
      md.push("", "### Modüller", "", "| Slug | Dosya | Ad (TR) | Name (EN) | Açıklama (TR) | Description (EN) | Kaynak (klasör ve ilk dosyalar) |", "|---|---|---|---|---|---|---|");
      for (const m of arch.modules) {
        md.push(`| \`${m.slug}\`${m.kind !== "code" ? ` (${m.kind})` : ""} | ${m.files.length} | ${cell(m.name.tr)} | ${cell(m.name.en)} | ${cell(m.description?.tr ?? "—")} | ${cell(m.description?.en ?? "—")} | \`${m.pathPatterns.join(", ")}\`<br>${m.files.slice(0, 4).map((f) => link(f)).join("<br>")}${m.files.length > 4 ? `<br>… +${m.files.length - 4}` : ""} |`);
      }
      md.push("", `Kenar: ${arch.edges.length} (çalışma zamanı ${arch.edges.filter((e) => e.runtime > 0).length}, yalnızca tip ${arch.edges.filter((e) => e.runtime === 0).length}) · döngü: ${arch.cycles.length ? arch.cycles.map((c) => c.join(" ↔ ")).join("; ") : "yok"} · karşılıklı import eden çift: ${arch.edges.filter((e) => e.mutual && e.from < e.to).length} · modülsüz kod dosyası: ${arch.unassignedFiles}`);

      const f = a.facts;
      md.push("", "### Deterministik bilgiler", "");
      md.push(`- Lisans: ${f.license ? `${f.license.spdx} (${link(f.license.source.path, f.license.source.line)})` : "bulunamadı"}`);
      md.push(`- Diller: ${f.languages.map((l) => `${l.language} %${l.share} (${l.files} dosya)`).join(", ") || "—"}`);
      md.push(`- Teknolojiler: ${f.technologies.map((t) => `${t.name}${t.version ? ` ${t.version}` : ""} [${t.category}] (${link(t.source.path, t.source.line)})`).join("; ") || "—"}${f.otherDevDependencies ? ` · ${f.otherDevDependencies} geliştirme bağımlılığı daha (listelenmedi)` : ""}`);
      md.push(`- Giriş noktaları (${f.entryPointsTotal}, ilk ${f.entryPoints.length}): ${f.entryPoints.map((e) => `${e.label} = \`${e.declared}\` → ${e.path ? link(e.path) : "depoda yok"}${e.inferred ? " (kaynağı çıkarıldı)" : ""} (${link(e.source.path, e.source.line)})`).join("; ") || "—"}`);

      md.push("", "### LLM çağrıları", "", "| # | Amaç | Model | Atlanan / denenen | Süre | İlk metin | Girdi | Çıktı | Düşünme | Sonuç |", "|---|---|---|---|---|---|---|---|---|---|");
      for (const c of a.calls) {
        totals.calls++;
        if (c.outcome === "valid") totals.valid++;
        totals.input += c.inputTokens;
        totals.output += c.outputTokens;
        totals.thought += c.thoughtTokens;
        totals.ms += c.ms;
        totals.byModel.set(c.model, (totals.byModel.get(c.model) ?? 0) + 1);
        md.push(`| ${c.attempt} | ${c.purpose} | ${c.model} | ${c.skipped.map((x) => `${x.model}: ${x.reason}`).join(", ") || "—"} | ${(c.ms / 1000).toFixed(1)} s | ${c.msToFirstText === null ? "—" : `${(c.msToFirstText / 1000).toFixed(1)} s`} | ${c.inputTokens} | ${c.outputTokens} | ${c.thoughtTokens} | ${c.outcome}${c.errors.length ? `: ${cell(c.errors.slice(0, 3).join("; "))}` : ""} |`);
      }
      md.push("");
    }
    md.push("## Toplam", "", `Başarılı (kaydedilen) çağrı: ${totals.valid}/${totals.calls} · model: ${[...totals.byModel].map(([m, n]) => `${m} ×${n}`).join(", ")} · girdi ${totals.input}, çıktı ${totals.output}, düşünme ${totals.thought} token · toplam ${(totals.ms / 1000).toFixed(1)} s.`, "", "Router'ın denediği ama 503/zaman aşımı veren modeller \"atlanan / denenen\" sütunundadır; bu denemeler de kotadan düşer (ayrıntı: `docs/stage-4/README.md`).", "");
    writeFileSync(out, md.join("\n"));
    console.log(JSON.stringify({ out, repos: wanted.length, calls: totals.calls }));
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
