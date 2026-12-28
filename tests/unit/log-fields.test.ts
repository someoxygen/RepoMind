import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Logging rule (logger/index.ts): never question text, code content, IPs or
 * secrets. Every log call in src/ is checked for field names that would carry
 * them; values must be ids, codes, counts or error class names.
 */
const FORBIDDEN = /\b(question|text|content|code(?!:\s*error\.code|:\s*err)|snippet|prompt|answer|history|message|body|ip|ipAddress|address|key|apiKey|token|secret|password|authorization|cookie|url|path)\s*[:,}]/;
const ALLOWED_VALUES = /code: (error\.code|code)\b|\{ code,|prompt: promptVersion|error: error instanceof Error \? error\.name|error: run\?\.error/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe("log calls carry no sensitive fields", () => {
  it("every logger call in src/ uses safe field names", () => {
    const bad: string[] = [];
    let n = 0;
    for (const f of files("src")) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\b(?:log|jobLog|logger|createLogger\([^)]*\))\??\.(?:debug|info|warn|error)\(\s*("[^"]*"|`[^`]*`)\s*(?:,\s*(\{[^;]*?\})\s*)?\)/g)) {
        n++;
        const fields = (m[2] ?? "").replace(ALLOWED_VALUES, "");
        if (/\$\{/.test(m[1]!) || FORBIDDEN.test(fields)) bad.push(`${f}: ${m[0].slice(0, 120)}`);
      }
      for (const m of src.matchAll(/console\.(log|info|warn|error)\(([^;]*)\)/g)) if (!f.endsWith(join("worker", "main.ts"))) bad.push(`${f}: ${m[0].slice(0, 120)}`);
    }
    expect(n).toBeGreaterThan(15);
    expect(bad).toEqual([]);
  });
});
