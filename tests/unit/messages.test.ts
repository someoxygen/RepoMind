import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import tr from "../../messages/tr.json";

/** Stage 5: TR and EN stay in step (same keys, same ICU placeholders, nothing left empty or untranslated). */
type Tree = { [k: string]: string | Tree };
const flat = (o: Tree, p = ""): [string, string][] => Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [[p + k, v] as [string, string]] : flat(v, `${p}${k}.`)));
const T = new Map(flat(tr as Tree));
const E = new Map(flat(en as Tree));
const placeholders = (s: string) => [...s.matchAll(/\{\s*([A-Za-z_]\w*)/g)].map((m) => m[1]).sort();
/** Words that are the same in Turkish developer usage, and the native language names. */
const SAME_OK = new Set(["locale.en", "locale.tr", "snapshot.commit", "workspace.commit", "summary.commit", "ask.model", "codePanel.commit", "architecture.edgeTitle"]);

describe("messages", () => {
  it("TR and EN have the same keys", () => {
    expect([...T.keys()].sort()).toEqual([...E.keys()].sort());
  });
  it("every message has the same placeholders in both languages", () => {
    const diff = [...E].filter(([k, v]) => T.has(k) && placeholders(v).join() !== placeholders(T.get(k)!).join()).map(([k]) => k);
    expect(diff).toEqual([]);
  });
  it("no empty message and no English text left in Turkish", () => {
    expect([...T, ...E].filter(([, v]) => !v.trim()).map(([k]) => k)).toEqual([]);
    expect([...E].filter(([k, v]) => T.get(k) === v && !SAME_OK.has(k)).map(([k]) => k)).toEqual([]);
  });
});
