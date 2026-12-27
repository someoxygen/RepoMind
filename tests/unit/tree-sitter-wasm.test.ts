import { describe, expect, it } from "vitest";
import { LANGUAGE_VERSION, MIN_COMPATIBLE_VERSION } from "web-tree-sitter";
import { createParser, loadGrammar, type GrammarId } from "@/modules/indexing/parsing/tree-sitter";

const SAMPLES: Record<GrammarId, string> = {
  typescript: "export function add(a: number, b: number): number { return a + b; }\nclass A { m(): void {} }\n",
  tsx: "export const C = () => <div className=\"x\">hi</div>;\n",
  javascript: "const x = require('./y');\nfunction f() { return 1; }\n",
  python: "import os\nclass A:\n    def m(self):\n        return 1\n",
};

describe("web-tree-sitter WASM grammars", () => {
  it.each(Object.keys(SAMPLES) as GrammarId[])("%s grammar has a compatible ABI and parses without errors", async (id) => {
    const lang = await loadGrammar(id);
    expect(lang.abiVersion).toBeGreaterThanOrEqual(MIN_COMPATIBLE_VERSION);
    expect(lang.abiVersion).toBeLessThanOrEqual(LANGUAGE_VERSION);
    const tree = (await createParser(id)).parse(SAMPLES[id]);
    expect(tree).not.toBeNull();
    expect(tree!.rootNode.hasError).toBe(false);
  });

  it("reports 0-based rows that map to 1-based lines", async () => {
    const tree = (await createParser("python")).parse(SAMPLES.python)!;
    const cls = tree.rootNode.namedChildren.find((n) => n?.type === "class_definition");
    expect(cls?.startPosition.row).toBe(1);
    expect(cls?.endPosition.row).toBe(3);
  });
});
