import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Tree = { [key: string]: string | Tree };
const load = (locale: string): Tree => JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as Tree;

function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

/** Top-level ICU argument names, e.g. {repo}, {count, plural, ...}. */
const args = (message: string) => new Set([...message.matchAll(/\{\s*([a-zA-Z_]\w*)\s*[,}]/g)].map((m) => m[1]));

const en = flatten(load("en"));
const tr = flatten(load("tr"));

describe("message catalogs", () => {
  it("tr.json and en.json have exactly the same keys", () => {
    const missingInTr = [...en.keys()].filter((k) => !tr.has(k));
    const missingInEn = [...tr.keys()].filter((k) => !en.has(k));
    expect({ missingInTr, missingInEn }).toEqual({ missingInTr: [], missingInEn: [] });
  });

  it("has no empty messages", () => {
    const empty = [...en, ...tr].filter(([, v]) => v.trim() === "").map(([k]) => k);
    expect(empty).toEqual([]);
  });

  it("uses the same ICU arguments in both languages", () => {
    const mismatched = [...en.keys()].filter((k) => {
      const a = [...args(en.get(k) ?? "")].sort().join();
      const b = [...args(tr.get(k) ?? "")].sort().join();
      return a !== b;
    });
    expect(mismatched).toEqual([]);
  });
});
