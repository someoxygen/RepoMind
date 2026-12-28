import type { Page } from "@playwright/test";

/**
 * Rendered size of the smallest visible text in the architecture diagram:
 * font size x the zoom of React Flow's viewport transform (a box-height ratio
 * would be skewed by integer offsetHeight rounding). Only text inside the visible
 * part of the diagram.
 */
export async function smallestDiagramText(page: Page): Promise<{ px: number; sample: string; count: number }> {
  return page.evaluate(() => {
    const root = document.querySelector("[data-testid=architecture-graph]");
    if (!root) return { px: 0, sample: "no diagram", count: 0 };
    const box = root.getBoundingClientRect();
    const vp = root.querySelector<HTMLElement>(".react-flow__viewport");
    const zoom = vp ? new DOMMatrixReadOnly(getComputedStyle(vp).transform).a : 1;
    let px = Infinity;
    let sample = "";
    let count = 0;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(".react-flow__node span, .react-flow__edgelabel-renderer div"))) {
      if (!el.textContent?.trim() || !el.offsetHeight) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < box.top || r.top > box.bottom || r.right < box.left || r.left > box.right) continue;
      const size = parseFloat(getComputedStyle(el).fontSize) * zoom;
      count++;
      if (size < px) {
        px = size;
        sample = el.textContent.trim().slice(0, 30);
      }
    }
    return { px: Number.isFinite(px) ? Math.round(px * 100) / 100 : 0, sample, count };
  });
}
