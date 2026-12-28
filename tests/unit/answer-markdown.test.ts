import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Citation } from "@/contracts/ask";
import { AnswerMarkdown, safeUrl } from "@/app/[locale]/snapshots/[id]/answer-markdown";

const c1: Citation = { id: "c1", path: "src/queue.ts", startLine: 3, endLine: 9, url: "https://github.com/o/n/blob/sha/src/queue.ts#L3-L9" };
const render = (text: string) => renderToStaticMarkup(createElement(AnswerMarkdown, { text, citations: new Map([["c1", c1]]), onCite: () => {}, citeLabel: (c: Citation) => c.path }));

describe("answer Markdown is safe (plan §8.4)", () => {
  it("never renders raw HTML, scripts or images", () => {
    const html = render(`Hello <script>alert('xss')</script> <img src=x onerror="alert(1)"> <b onclick="x()">bold</b>\n\n![img](https://evil.example/x.png)`);
    expect(html).not.toMatch(/<script|<img|onerror|onclick|<b[ >]/i);
  });
  it("drops javascript:, data: and other non-http links; keeps https with rel=noopener", () => {
    const html = render("[a](javascript:alert(document.cookie)) [b](data:text/html,<script>x</script>) [c](vbscript:x) [d](https://example.com/ok)");
    expect(html).not.toMatch(/javascript:|data:|vbscript:/i);
    expect(html).toContain('href="https://example.com/ok"');
    expect(html).toContain('rel="noopener noreferrer nofollow ugc"');
    expect(safeUrl("JaVaScRiPt:alert(1)")).toBe("");
    expect(safeUrl("/relative")).toBe("");
    expect(safeUrl("cite:c3")).toBe("cite:c3");
  });
  it("turns valid citation markers into buttons and removes unknown ones", () => {
    const html = render("Uses a queue [[c1]] and [[c9]].");
    expect(html).toContain('data-testid="citation"');
    expect(html).toContain('data-path="src/queue.ts"');
    // Visible number first, then the label for screen readers (accessible name starts with the visible text).
    expect(html).toMatch(/>1<span class="sr-only"> src\/queue\.ts<\/span><\/button>/);
    expect(html).not.toContain("aria-label");
    expect(html).not.toContain("c9");
  });
});
