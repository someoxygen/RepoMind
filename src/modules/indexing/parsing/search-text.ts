import { createHash } from "node:crypto";

/**
 * Full-text search input: the content plus path, symbol and identifier parts,
 * so `getUserName`, `get_user_name` and "user name" all match (spec §6.2).
 */
export function buildSearchText(path: string, symbol: string | null, content: string): string {
  const parts = new Set<string>();
  for (const word of [path, symbol ?? ""].join(" ").split(/[^A-Za-z0-9_$]+/)) splitIdentifier(word).forEach((p) => parts.add(p));
  for (const m of content.matchAll(/[A-Za-z_$][A-Za-z0-9_$]{2,}/g)) {
    const pieces = splitIdentifier(m[0]);
    if (pieces.length > 1) pieces.forEach((p) => parts.add(p));
    if (parts.size > 2_000) break;
  }
  return `${path}\n${symbol ?? ""}\n${[...parts].join(" ")}\n${content}`;
}

/** "parseHTTPResponse_v2" -> ["parse", "http", "response", "v2"] */
export function splitIdentifier(id: string): string[] {
  return id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_$\-.\/]+/)
    .map((s) => s.toLowerCase())
    .filter((s) => s.length >= 2);
}

/** Embedding input: path + symbol path + content (spec §5.8). */
export function embeddingInput(path: string, parent: string | null, symbol: string | null, content: string): string {
  const symbolPath = [parent, symbol].filter(Boolean).join(".");
  return `${path}${symbolPath ? `\n${symbolPath}` : ""}\n\n${content}`;
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
