import { and, asc, eq, sql } from "drizzle-orm";
import type { ArchitectureResponse, EdgeImportsResponse, LocalizedText, RepoAnalysis, SummaryResponse } from "@/contracts/architecture";
import { repoAnalysis } from "@/contracts/architecture";
import { type Database, fileDependencies, files, moduleFiles, modules, repositories, snapshots } from "@/infrastructure/db";
import { importStatementEnd, moduleGraph } from "./graph";

/** Read side of Stage 4: Summary tab, Architecture tab, edge import lines, answer context. Every query filters by snapshot. */

function parseAnalysis(raw: unknown): RepoAnalysis | null {
  if (!raw) return null;
  const r = repoAnalysis.safeParse(raw);
  return r.success ? r.data : null;
}

export async function getSummary(db: Database, snapshotId: string): Promise<SummaryResponse | null> {
  const [row] = await db
    .select({ owner: repositories.owner, name: repositories.name, description: repositories.description, license: repositories.licenseSpdx, commitSha: snapshots.commitSha, analysis: snapshots.analysis })
    .from(snapshots)
    .innerJoin(repositories, eq(repositories.id, snapshots.repositoryId))
    .where(eq(snapshots.id, snapshotId));
  if (!row) return null;
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(modules).where(eq(modules.snapshotId, snapshotId));
  return {
    repository: { owner: row.owner, name: row.name, description: row.description, licenseSpdx: row.license },
    commitSha: row.commitSha,
    analysis: parseAnalysis(row.analysis),
    moduleCount: count?.n ?? 0,
  };
}

export async function getArchitecture(db: Database, snapshotId: string): Promise<ArchitectureResponse> {
  const mods = await db
    .select({ id: modules.id, slug: modules.slug, name: modules.name, description: modules.description, kind: modules.kind, origin: modules.origin, pathPatterns: modules.pathPatterns })
    .from(modules)
    .where(eq(modules.snapshotId, snapshotId))
    .orderBy(asc(modules.slug));
  const memberRows = await db
    .select({ moduleId: moduleFiles.moduleId, path: files.path })
    .from(moduleFiles)
    .innerJoin(files, eq(files.id, moduleFiles.fileId))
    .where(eq(files.snapshotId, snapshotId))
    .orderBy(asc(files.path));
  const slugOf = new Map(mods.map((m) => [m.id, m.slug]));
  const filesOf = new Map<string, string[]>();
  const moduleOfPath = new Map<string, string>();
  for (const r of memberRows) {
    const slug = slugOf.get(r.moduleId);
    if (!slug) continue;
    (filesOf.get(slug) ?? filesOf.set(slug, []).get(slug)!).push(r.path);
    moduleOfPath.set(r.path, slug);
  }
  const deps = await db.execute<{ source: string; target: string; type_only: boolean }>(sql`
    SELECT sf.path AS source, tf.path AS target, d.type_only
      FROM ${fileDependencies} d
      JOIN ${files} sf ON sf.id = d.source_file_id
      JOIN ${files} tf ON tf.id = d.target_file_id
     WHERE d.snapshot_id = ${snapshotId} AND sf.snapshot_id = ${snapshotId} AND tf.snapshot_id = ${snapshotId}`);
  const graph = moduleGraph(
    deps.map((d) => ({ source: d.source, target: d.target, typeOnly: d.type_only })),
    moduleOfPath,
  );
  const [codeFiles] = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM ${files} f
     WHERE f.snapshot_id = ${snapshotId} AND f.language IN ('typescript', 'tsx', 'javascript', 'python')
       AND NOT EXISTS (SELECT 1 FROM ${moduleFiles} mf WHERE mf.file_id = f.id)`);
  return {
    modules: mods.map((m) => ({
      slug: m.slug,
      name: { tr: m.name.tr ?? m.slug, en: m.name.en ?? m.name.tr ?? m.slug },
      description: m.description?.tr && m.description.en ? { tr: m.description.tr, en: m.description.en } : null,
      kind: m.kind,
      origin: m.origin,
      pathPatterns: m.pathPatterns,
      files: filesOf.get(m.slug) ?? [],
    })),
    edges: graph.edges,
    cycles: graph.cycles,
    internalImports: graph.internalImports,
    unassignedFiles: codeFiles?.n ?? 0,
  };
}

export const EDGE_IMPORTS_LIMIT = 200;

/** The file-level import lines behind one module edge. */
export async function getEdgeImports(db: Database, snapshotId: string, from: string, to: string): Promise<EdgeImportsResponse | null> {
  const [a, b] = await Promise.all(
    [from, to].map((slug) =>
      db
        .select({ id: modules.id })
        .from(modules)
        .where(and(eq(modules.snapshotId, snapshotId), eq(modules.slug, slug)))
        .then((r) => r[0]?.id),
    ),
  );
  if (!a || !b) return null;
  const rows = await db.execute<{ source: string; line: number; specifier: string; target: string; kind: string; type_only: boolean; total: number; head: string }>(sql`
    SELECT sf.path AS source, d.import_line AS line,
           array_to_string((string_to_array(sf.content, E'\n'))[d.import_line : d.import_line + 59], E'\n') AS head, d.specifier, tf.path AS target, d.kind, d.type_only, count(*) OVER ()::int AS total
      FROM ${fileDependencies} d
      JOIN ${files} sf ON sf.id = d.source_file_id
      JOIN ${files} tf ON tf.id = d.target_file_id
      JOIN ${moduleFiles} ms ON ms.file_id = sf.id
      JOIN ${moduleFiles} mt ON mt.file_id = tf.id
     WHERE d.snapshot_id = ${snapshotId} AND sf.snapshot_id = ${snapshotId} AND tf.snapshot_id = ${snapshotId}
       AND ms.module_id = ${a} AND mt.module_id = ${b}
     ORDER BY sf.path, d.import_line, tf.path
     LIMIT ${EDGE_IMPORTS_LIMIT}`);
  return {
    from,
    to,
    total: rows[0]?.total ?? 0,
    imports: rows.map((r) => ({
      source: r.source,
      line: r.line,
      endLine: r.line - 1 + (importStatementEnd(r.head.split("\n"), 1, r.specifier) ?? 1),
      specifier: r.specifier,
      target: r.target,
      kind: r.kind,
      typeOnly: r.type_only,
    })),
  };
}

/**
 * The validated repo summary as plain text for overview questions (Stage 4,
 * step 8): purpose, highlights and module names, each with its source paths.
 * null when there is no LLM analysis; the README stays a separate source.
 */
export async function getRepoSummaryForPrompt(db: Database, snapshotId: string, locale: "tr" | "en"): Promise<{ text: string; sources: string[] } | null> {
  const [row] = await db.select({ analysis: snapshots.analysis }).from(snapshots).where(eq(snapshots.id, snapshotId));
  const a = parseAnalysis(row?.analysis);
  if (!a?.llm) return null;
  const pick = (t: LocalizedText) => t[locale] || t.en;
  const mods = await db
    .select({ slug: modules.slug, name: modules.name, description: modules.description, kind: modules.kind })
    .from(modules)
    .where(eq(modules.snapshotId, snapshotId))
    .orderBy(asc(modules.slug));
  const lines = [`Purpose: ${pick(a.llm.purpose)} (sources: ${a.llm.purpose.sources.join(", ")})`];
  for (const h of a.llm.highlights) lines.push(`- ${pick(h)} (sources: ${h.sources.join(", ")})`);
  if (a.facts.technologies.length) lines.push(`Technologies: ${a.facts.technologies.slice(0, 15).map((t) => t.name).join(", ")}`);
  if (a.facts.entryPoints.length) lines.push(`Entry points: ${a.facts.entryPoints.map((e) => `${e.label} -> ${e.path ?? e.declared}`).join("; ")}`);
  lines.push("Modules:");
  for (const m of mods) {
    if (m.kind === "tests") continue;
    const name = m.name[locale] ?? m.name.en ?? m.slug;
    const desc = m.description ? (m.description[locale] ?? m.description.en ?? "") : "";
    lines.push(`- ${name} (${m.slug})${desc ? `: ${desc}` : ""}`);
  }
  const sources = [...new Set([...a.llm.purpose.sources, ...a.llm.highlights.flatMap((h) => h.sources)])];
  return { text: lines.join("\n"), sources };
}
