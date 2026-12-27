import type { Node, Tree } from "web-tree-sitter";
import { sliceLines } from "../text";
import { type GrammarId, createParser, type Parser } from "./tree-sitter";

/**
 * Splits a file into chunks at function/class/method boundaries (TS/JS/Python)
 * or fixed line windows (everything else), and extracts import statements in
 * the same AST pass. Lines are 1-based and inclusive; chunk content is always
 * exactly `sliceLines(file, startLine, endLine)`.
 */

export const CHUNKER_LIMITS = {
  /** Symbols longer than this are split into overlapping windows. */
  maxSymbolLines: 150,
  windowLines: 60,
  windowOverlap: 10,
  /** Hard cap so an embedding input can never approach the model limit (never truncated silently). */
  maxChunkChars: 8_000,
} as const;

export interface ChunkDraft {
  symbolName: string | null;
  symbolKind: string;
  parentSymbol: string | null;
  startLine: number;
  endLine: number;
  content: string;
}

export interface ImportRef {
  specifier: string;
  line: number;
  kind: "import" | "type" | "reexport" | "require" | "dynamic" | "python";
  /** Python `from x import a, b`: imported names (may be submodules). */
  names?: string[];
}

export interface ParsedFile {
  chunks: ChunkDraft[];
  imports: ImportRef[];
  parseErrors: boolean;
}

const GRAMMAR_FOR: Record<string, GrammarId> = { typescript: "typescript", tsx: "tsx", javascript: "javascript", python: "python" };

export class Chunker {
  private parsers = new Map<GrammarId, Promise<Parser>>();

  private parser(id: GrammarId): Promise<Parser> {
    let p = this.parsers.get(id);
    if (!p) {
      p = createParser(id);
      this.parsers.set(id, p);
    }
    return p;
  }

  async parse(language: string, content: string): Promise<ParsedFile> {
    const lines = content.split("\n");
    const lineCount = content.endsWith("\n") ? lines.length - 1 : lines.length;
    const grammar = GRAMMAR_FOR[language];
    if (!grammar || lineCount === 0) {
      return { chunks: windowChunks(content, 1, lineCount, null, "text", null), imports: [], parseErrors: false };
    }
    // tree-sitter-javascript parses JSX natively; .tsx uses the tsx grammar.
    const tree = (await this.parser(grammar)).parse(content);
    if (!tree) return { chunks: windowChunks(content, 1, lineCount, null, "code", null), imports: [], parseErrors: true };
    try {
      const ranges = grammar === "python" ? pythonSymbols(tree.rootNode) : jsSymbols(tree.rootNode);
      const imports = grammar === "python" ? pythonImports(tree.rootNode) : jsImports(tree.rootNode);
      return { chunks: buildChunks(content, lineCount, ranges), imports, parseErrors: tree.rootNode.hasError };
    } finally {
      tree.delete();
    }
  }
}

interface SymbolRange {
  name: string | null;
  kind: string;
  parent: string | null;
  start: number; // 1-based
  end: number;
}

// ---------- symbols: TypeScript / JavaScript ----------

const JS_DECL: Record<string, string> = {
  function_declaration: "function",
  generator_function_declaration: "function",
  class_declaration: "class",
  abstract_class_declaration: "class",
  interface_declaration: "interface",
  type_alias_declaration: "type",
  enum_declaration: "enum",
  module: "namespace",
  internal_module: "namespace",
};
const JS_FN_VALUES = new Set(["arrow_function", "function_expression", "function", "generator_function", "class", "class_expression"]);

function jsSymbols(root: Node): SymbolRange[] {
  const out: SymbolRange[] = [];
  for (const top of root.namedChildren) {
    if (!top) continue;
    const startWithComments = leadingCommentStart(top);
    let node: Node = top;
    if (node.type === "export_statement") {
      const inner = node.childForFieldName("declaration") ?? node.namedChildren.find((c) => c && (JS_DECL[c.type] || c.type === "lexical_declaration"));
      if (!inner) continue;
      node = inner;
    }
    const kind = JS_DECL[node.type];
    if (kind) {
      const name = node.childForFieldName("name")?.text ?? null;
      const range = { name, kind, parent: null, start: startWithComments, end: node.endPosition.row + 1 };
      if (kind === "class") out.push(...splitClass(range, node.childForFieldName("body"), jsMembers));
      else out.push(range);
      continue;
    }
    if (node.type === "lexical_declaration" || node.type === "variable_declaration") {
      const declarators = node.namedChildren.filter((c) => c?.type === "variable_declarator");
      const fn = declarators.find((d) => d && JS_FN_VALUES.has(d.childForFieldName("value")?.type ?? ""));
      if (fn) {
        const value = fn.childForFieldName("value");
        const isClass = value?.type === "class" || value?.type === "class_expression";
        const range = { name: fn.childForFieldName("name")?.text ?? null, kind: isClass ? "class" : "function", parent: null, start: startWithComments, end: top.endPosition.row + 1 };
        if (isClass) out.push(...splitClass(range, value?.childForFieldName("body") ?? null, jsMembers));
        else out.push(range);
      }
    }
  }
  return out;
}

function jsMembers(body: Node, parent: string | null): SymbolRange[] {
  const out: SymbolRange[] = [];
  for (const m of body.namedChildren) {
    if (!m) continue;
    if (m.type === "method_definition" || m.type === "abstract_method_signature" || (m.type === "public_field_definition" && JS_FN_VALUES.has(m.childForFieldName("value")?.type ?? ""))) {
      const name = (m.childForFieldName("name") ?? m.childForFieldName("property"))?.text ?? null;
      out.push({ name, kind: "method", parent, start: leadingCommentStart(m), end: m.endPosition.row + 1 });
    }
  }
  return out;
}

// ---------- symbols: Python ----------

function pythonSymbols(root: Node): SymbolRange[] {
  const out: SymbolRange[] = [];
  for (const top of root.namedChildren) {
    if (!top) continue;
    const def = top.type === "decorated_definition" ? top.childForFieldName("definition") : top;
    if (!def) continue;
    const start = leadingCommentStart(top);
    const name = def.childForFieldName("name")?.text ?? null;
    if (def.type === "function_definition") out.push({ name, kind: "function", parent: null, start, end: top.endPosition.row + 1 });
    else if (def.type === "class_definition") {
      out.push(...splitClass({ name, kind: "class", parent: null, start, end: top.endPosition.row + 1 }, def.childForFieldName("body"), pythonMembers));
    }
  }
  return out;
}

function pythonMembers(body: Node, parent: string | null): SymbolRange[] {
  const out: SymbolRange[] = [];
  for (const m of body.namedChildren) {
    if (!m) continue;
    const def = m.type === "decorated_definition" ? m.childForFieldName("definition") : m;
    if (def?.type === "function_definition") {
      out.push({ name: def.childForFieldName("name")?.text ?? null, kind: "method", parent, start: leadingCommentStart(m), end: m.endPosition.row + 1 });
    }
  }
  return out;
}

/** A class that fits is one chunk; a long class becomes a header chunk + one chunk per method. */
function splitClass(cls: SymbolRange, body: Node | null, members: (body: Node, parent: string | null) => SymbolRange[]): SymbolRange[] {
  if (cls.end - cls.start + 1 <= CHUNKER_LIMITS.maxSymbolLines || !body) return [cls];
  const methods = members(body, cls.name);
  if (methods.length === 0) return [cls];
  const first = methods[0]!;
  const header: SymbolRange = { ...cls, end: Math.max(cls.start, first.start - 1) };
  return [header, ...methods];
}

/** Includes directly preceding comments (JSDoc, # comments) in the symbol's range. */
function leadingCommentStart(node: Node): number {
  let start = node.startPosition.row;
  let prev = node.previousNamedSibling;
  while (prev && prev.type === "comment" && prev.endPosition.row >= start - 1) {
    start = prev.startPosition.row;
    prev = prev.previousNamedSibling;
  }
  return start + 1;
}

// ---------- imports ----------

function stringValue(node: Node | null | undefined): string | null {
  if (!node || (node.type !== "string" && node.type !== "template_string")) return null;
  if (node.type === "template_string" && node.namedChildren.some((c) => c?.type === "template_substitution")) return null;
  const text = node.text;
  return text.length >= 2 ? text.slice(1, -1) : null;
}

function jsImports(root: Node): ImportRef[] {
  const out: ImportRef[] = [];
  const visit = (node: Node) => {
    if (node.type === "import_statement") {
      const spec = stringValue(node.childForFieldName("source"));
      const typeOnly = node.children.some((c) => c?.type === "type");
      if (spec !== null) out.push({ specifier: spec, line: node.startPosition.row + 1, kind: typeOnly ? "type" : "import" });
      return;
    }
    if (node.type === "export_statement") {
      const spec = stringValue(node.childForFieldName("source"));
      if (spec !== null) {
        out.push({ specifier: spec, line: node.startPosition.row + 1, kind: "reexport" });
        return;
      }
    }
    if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      const args = node.childForFieldName("arguments");
      const first = args?.namedChildren[0];
      if (fn && first && args && args.namedChildCount === 1) {
        const spec = stringValue(first);
        if (spec !== null && fn.type === "identifier" && fn.text === "require") out.push({ specifier: spec, line: node.startPosition.row + 1, kind: "require" });
        else if (spec !== null && fn.type === "import") out.push({ specifier: spec, line: node.startPosition.row + 1, kind: "dynamic" });
      }
    }
    for (const child of node.namedChildren) if (child) visit(child);
  };
  visit(root);
  return out;
}

function pythonImports(root: Node): ImportRef[] {
  const out: ImportRef[] = [];
  const visit = (node: Node) => {
    if (node.type === "import_statement") {
      for (const c of node.namedChildren) {
        const name = c?.type === "aliased_import" ? c.childForFieldName("name") : c;
        if (name?.type === "dotted_name") out.push({ specifier: name.text, line: node.startPosition.row + 1, kind: "python" });
      }
      return;
    }
    if (node.type === "import_from_statement") {
      const moduleName = node.childForFieldName("module_name");
      if (!moduleName) return;
      const names: string[] = [];
      for (const c of node.childrenForFieldName("name")) {
        const n = c?.type === "aliased_import" ? c.childForFieldName("name") : c;
        if (n?.type === "dotted_name") names.push(n.text);
      }
      out.push({ specifier: moduleName.text.replace(/\s+/g, ""), line: node.startPosition.row + 1, kind: "python", names });
      return;
    }
    for (const child of node.namedChildren) if (child) visit(child);
  };
  visit(root);
  return out;
}

// ---------- chunk assembly ----------

function buildChunks(content: string, lineCount: number, ranges: SymbolRange[]): ChunkDraft[] {
  const lines = content.split("\n");
  const covered = new Uint8Array(lineCount + 2);
  const chunks: ChunkDraft[] = [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);

  for (const r of sorted) {
    const start = Math.max(1, r.start);
    const end = Math.min(lineCount, r.end);
    if (end < start) continue;
    for (let l = start; l <= end; l++) covered[l] = 1;
    chunks.push(...windowChunks(content, start, end, r.name, r.kind, r.parent, CHUNKER_LIMITS.maxSymbolLines));
  }

  // Code outside any symbol (imports, top-level statements) becomes "code" chunks.
  let gapStart = 0;
  for (let l = 1; l <= lineCount + 1; l++) {
    const inGap = l <= lineCount && !covered[l];
    if (inGap && gapStart === 0) gapStart = l;
    if (!inGap && gapStart !== 0) {
      let s = gapStart;
      let e = l - 1;
      while (s <= e && (lines[s - 1] ?? "").trim() === "") s++;
      while (e >= s && (lines[e - 1] ?? "").trim() === "") e--;
      if (s <= e) chunks.push(...windowChunks(content, s, e, null, "code", null));
      gapStart = 0;
    }
  }
  return chunks.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}

/**
 * One chunk if the range fits, otherwise overlapping windows. Windows are also
 * shrunk until they fit maxChunkChars, so no embedding input is ever cut.
 */
function windowChunks(
  content: string,
  start: number,
  end: number,
  name: string | null,
  kind: string,
  parent: string | null,
  fitLines: number = CHUNKER_LIMITS.windowLines,
): ChunkDraft[] {
  if (end < start) return [];
  const make = (s: number, e: number): ChunkDraft => ({ symbolName: name, symbolKind: kind, parentSymbol: parent, startLine: s, endLine: e, content: sliceLines(content, s, e) });
  const whole = make(start, end);
  if (end - start + 1 <= fitLines && whole.content.length <= CHUNKER_LIMITS.maxChunkChars) return [whole];

  const out: ChunkDraft[] = [];
  const { windowLines, windowOverlap } = CHUNKER_LIMITS;
  let s = start;
  while (s <= end) {
    let e = Math.min(end, s + windowLines - 1);
    let chunk = make(s, e);
    while (chunk.content.length > CHUNKER_LIMITS.maxChunkChars && e > s) {
      e = s + Math.floor((e - s) / 2);
      chunk = make(s, e);
    }
    out.push(chunk);
    if (e >= end) break;
    s = Math.max(s + 1, e - windowOverlap + 1);
  }
  return out;
}

export type { Tree };
