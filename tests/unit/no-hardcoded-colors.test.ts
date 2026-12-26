import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/** Components must use semantic tokens, never raw colors (spec §11). */
function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (path.endsWith(".tsx")) yield path;
  }
}

const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const RULES = [
  { name: "hex color", re: /#[0-9a-fA-F]{3,8}\b/ },
  { name: "rgb/hsl color", re: /\b(?:rgb|rgba|hsl|hsla|oklch)\(/ },
  { name: "Tailwind palette class", re: new RegExp(`\\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|decoration)-(?:${PALETTE})-\\d{2,3}\\b`) },
  { name: "Tailwind black/white", re: /\b(?:bg|text|border)-(?:black|white)\b/ },
];

// The viewport theme-color meta must be literal values; it mirrors --background.
const ALLOWED = new Set([join("src", "app", "[locale]", "layout.tsx")]);

it("no component uses a hard-coded color", () => {
  const violations: string[] = [];
  for (const file of walk("src")) {
    if (ALLOWED.has(file)) continue;
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        for (const rule of RULES) if (rule.re.test(line)) violations.push(`${file}:${i + 1} ${rule.name}`);
      });
  }
  expect(violations).toEqual([]);
});
