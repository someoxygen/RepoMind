/**
 * Streaming citation parser (plan §9.3). The model writes markers such as
 * [[c3]], [[c1, c4]] or [[no_evidence]]; deltas may split a marker anywhere
 * ("[[c", "1]]"). The parser holds back only what could still become a
 * marker and emits:
 *   - text with valid markers normalized to "[[cN]]" (one per id);
 *   - the first use of each valid id (for the citation event);
 *   - unknown ids and malformed markers are removed and reported.
 * Path, lines and commit come from the server's source table, never from the
 * model's text.
 */

export type ParsedPiece = { type: "text"; text: string } | { type: "cite"; id: string; first: boolean } | { type: "no_evidence" } | { type: "dropped"; marker: string };

/** Longest marker we wait for before treating "[[" as plain text. */
const MAX_MARKER = 48;
const MARKER_BODY = /^[a-z0-9_,\s]*$/i;

export class CitationParser {
  private buf = "";
  private readonly used = new Set<string>();
  noEvidence = false;
  readonly dropped: string[] = [];
  /** Whitespace in front of a removed marker; dropped if the next text starts with a space or punctuation. */
  private removedWs: string | null = null;

  constructor(private readonly validIds: ReadonlySet<string>) {}

  get usedIds(): string[] {
    return [...this.used];
  }

  push(delta: string): ParsedPiece[] {
    this.buf += delta;
    return this.drain(false);
  }

  /** End of stream: whatever is held back is plain text (or a dangling marker, dropped). */
  end(): ParsedPiece[] {
    return this.drain(true);
  }

  private drain(final: boolean): ParsedPiece[] {
    const out: ParsedPiece[] = [];
    const text = (t: string) => {
      if (!t) return;
      if (this.removedWs !== null) {
        if (!/^[\s.,;:!?)\]]/.test(t)) t = this.removedWs + t;
        this.removedWs = null;
      }
      const last = out.at(-1);
      if (last?.type === "text") last.text += t;
      else out.push({ type: "text", text: t });
    };
    for (;;) {
      const open = this.buf.indexOf("[[");
      if (open < 0) {
        // A trailing "[" may start a marker, and trailing whitespace may sit in front of one.
        const keep = final ? this.buf.length : this.buf.search(/\s*\[?$/);
        text(this.buf.slice(0, keep));
        this.buf = this.buf.slice(keep);
        return out;
      }
      // Hold the whitespace in front of the marker until we know whether the marker stays.
      const wsStart = this.buf.slice(0, open).search(/\s*$/);
      const ws = this.buf.slice(wsStart, open);
      text(this.buf.slice(0, wsStart));
      this.buf = this.buf.slice(open);
      const close = this.buf.indexOf("]]");
      const body = close >= 0 ? this.buf.slice(2, close) : this.buf.slice(2);
      if (close < 0) {
        // "[[c1]" may still get its second "]".
        const pending = body.endsWith("]") ? body.slice(0, -1) : body;
        if (!final && pending.length <= MAX_MARKER && MARKER_BODY.test(pending)) {
          this.buf = ws + this.buf; // wait for more
          return out;
        }
        if (final && MARKER_BODY.test(pending) && pending.length <= MAX_MARKER) {
          // Unterminated marker at the very end: drop it (and the space in front).
          this.dropped.push(this.buf);
          out.push({ type: "dropped", marker: this.buf });
          this.buf = "";
          return out;
        }
        text(`${ws}[[`);
        this.buf = this.buf.slice(2);
        continue;
      }
      if (body.length > MAX_MARKER || !MARKER_BODY.test(body)) {
        // Not a marker (e.g. "[[" inside code): keep the text.
        text(`${ws}[[`);
        this.buf = this.buf.slice(2);
        continue;
      }
      const marker = this.buf.slice(0, close + 2);
      this.buf = this.buf.slice(close + 2);
      let wsOut = false;
      for (const raw of body.split(/[\s,]+/).filter(Boolean)) {
        const id = raw.toLowerCase();
        if (id === "no_evidence") {
          this.noEvidence = true;
          out.push({ type: "no_evidence" });
        } else if (this.validIds.has(id)) {
          if (!wsOut) {
            text(ws);
            wsOut = true;
          }
          const first = !this.used.has(id);
          this.used.add(id);
          out.push({ type: "cite", id, first });
        } else {
          this.dropped.push(raw);
          out.push({ type: "dropped", marker: raw });
        }
      }
      if (body.trim() === "") {
        this.dropped.push(marker);
        out.push({ type: "dropped", marker });
      }
      if (!wsOut && ws) this.removedWs = ws;
    }
  }
}

/** Removes every marker from stored text (history sent back by the browser). */
export function stripMarkers(text: string): string {
  return text.replace(/\[\[[a-z0-9_,\s]{0,48}\]\]/gi, "").replace(/[ \t]{2,}/g, " ");
}
