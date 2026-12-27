/**
 * Text normalization. Line numbers must match GitHub's view of the file at the
 * pinned commit: line N is the N-th segment when splitting on "\n".
 * CRLF becomes LF (same line count); a lone CR is kept as a character, because
 * it does not start a new line in that numbering either.
 */
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

/** Returns normalized text, or null if the bytes are not valid UTF-8. BOM is removed. */
export function decodeText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return null;
  }
  return text.replaceAll("\r\n", "\n");
}

export function countLines(text: string): number {
  if (text === "") return 0;
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return text.endsWith("\n") ? n - 1 : n;
}

/** 1-based inclusive line slice; the inverse of how chunks are cited. */
export function sliceLines(text: string, startLine: number, endLine: number): string {
  return text.split("\n").slice(startLine - 1, endLine).join("\n");
}
