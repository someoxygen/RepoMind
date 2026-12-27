import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/**
 * Server output check after `pnpm build` (Stage 3B review).
 *
 *   pnpm build:trace [--json out.json] [--list]
 *
 * Reads every *.nft.json under .next/server (the files a server function is
 * deployed with) and reports the unique traced files outside .next and their
 * total size, grouped by top folder. Fails when a forbidden path is traced:
 * .env files, tests, eval data, screenshots, docs, the git folder. Prints
 * paths and sizes only, never file contents.
 */
const root = process.cwd();
const serverDir = join(root, ".next", "server");
if (!existsSync(serverDir)) throw new Error("run pnpm build first");

const FORBIDDEN: [string, RegExp][] = [
  [".env files", /(^|\/)\.env(\..*)?$/],
  ["tests", /^(tests|test-results|playwright-report)\//],
  ["eval data", /^evals\//],
  ["screenshots", /(^|\/)screenshots\//],
  ["docs", /^docs\//],
  ["git folder", /^\.git\//],
  ["scripts", /^scripts\//],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".nft.json")) out.push(p);
  }
  return out;
}

const traces = walk(serverDir);
const files = new Set<string>();
for (const t of traces) {
  const { files: listed } = JSON.parse(readFileSync(t, "utf8")) as { files: string[] };
  for (const f of listed) {
    const abs = resolve(dirname(t), f);
    const rel = relative(root, abs).split(sep).join("/");
    if (!rel.startsWith(".next/") && !rel.startsWith("..")) files.add(rel);
  }
}

const groups = new Map<string, { files: number; bytes: number }>();
let total = 0;
const wasm: string[] = [];
for (const f of files) {
  const abs = join(root, f);
  if (!existsSync(abs) || statSync(abs).isDirectory()) continue;
  const size = statSync(abs).size;
  total += size;
  const parts = f.split("/");
  const key = parts[0] === "node_modules" ? `node_modules/${parts[1]?.startsWith("@") ? `${parts[1]}/${parts[2]}` : parts[1]}` : parts.length > 1 ? `${parts[0]}/` : f;
  const g = groups.get(key) ?? { files: 0, bytes: 0 };
  g.files++;
  g.bytes += size;
  groups.set(key, g);
  if (f.endsWith(".wasm")) wasm.push(`${f} (${(size / 1024).toFixed(0)} KiB)`);
}

const violations = FORBIDDEN.map(([name, re]) => ({ name, count: [...files].filter((f) => re.test(f)).length }));
const mib = (b: number) => `${(b / 1024 / 1024).toFixed(2)} MiB`;
console.log(`traces: ${traces.length}, unique traced files outside .next: ${files.size}, total ${mib(total)}`);
console.log("largest groups:");
for (const [k, g] of [...groups].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 15)) console.log(`  ${mib(g.bytes).padStart(10)}  ${String(g.files).padStart(5)} files  ${k}`);
console.log(`wasm files: ${wasm.length ? wasm.join(", ") : "none"}`);
for (const v of violations) console.log(`${v.count === 0 ? "ok  " : "FAIL"} ${v.name}: ${v.count} traced`);
if (process.argv.includes("--list")) for (const f of [...files].sort()) console.log(f);
const jsonAt = process.argv.indexOf("--json");
if (jsonAt > 0) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[jsonAt + 1]!, `${JSON.stringify({ traces: traces.length, files: files.size, bytes: total, groups: Object.fromEntries(groups), wasm, violations }, null, 2)}\n`);
}
if (violations.some((v) => v.count > 0)) process.exit(1);
