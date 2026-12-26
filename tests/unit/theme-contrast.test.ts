import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Reads the real token values from globals.css so the test checks what ships. */
const css = readFileSync("src/app/globals.css", "utf8");

function tokens(selector: ":root" | ".dark"): Record<string, string> {
  const escaped = selector.replace(".", "\\.");
  const block = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  if (!block) throw new Error(`no ${selector} block`);
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const REQUIRED = [
  "background", "surface", "surface-raised", "text", "muted", "border", "accent",
  "accent-contrast", "citation", "citation-bg", "success", "warning", "danger", "focus",
];

// [foreground, background, minimum ratio] — 4.5 for text, 3 for UI components (WCAG 1.4.11).
const PAIRS: [string, string, number][] = [
  ["text", "background", 4.5],
  ["text", "surface", 4.5],
  ["text", "surface-raised", 4.5],
  ["muted", "background", 4.5],
  ["muted", "surface", 4.5],
  ["muted", "surface-raised", 4.5],
  ["accent", "background", 4.5],
  ["accent", "surface", 4.5],
  ["accent-contrast", "accent", 4.5],
  ["citation", "surface", 4.5],
  ["text", "citation-bg", 4.5],
  ["success", "surface", 4.5],
  ["warning", "surface", 4.5],
  ["danger", "surface", 4.5],
  ["danger", "background", 4.5],
  ["focus", "background", 3],
];

describe.each([":root", ".dark"] as const)("theme %s", (selector) => {
  const t = tokens(selector);

  it("defines every semantic token", () => {
    expect(REQUIRED.filter((k) => !t[k])).toEqual([]);
  });

  it.each(PAIRS)("%s on %s meets %d:1", (fg, bg, min) => {
    expect(contrast(t[fg] ?? "", t[bg] ?? "")).toBeGreaterThanOrEqual(min);
  });
});

it("dark theme is not an inversion of the light theme", () => {
  const light = tokens(":root");
  const dark = tokens(".dark");
  const invert = (hex: string) =>
    "#" + [1, 3, 5].map((i) => (255 - parseInt(hex.slice(i, i + 2), 16)).toString(16).padStart(2, "0")).join("");
  const inverted = REQUIRED.filter((k) => invert(light[k] ?? "").toLowerCase() === (dark[k] ?? "").toLowerCase());
  expect(inverted).toEqual([]);
});
