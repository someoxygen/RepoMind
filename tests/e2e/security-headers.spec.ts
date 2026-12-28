import { expect, test } from "./fixtures";

/**
 * Stage 5: security headers on the production build. A CSP violation is a
 * console error, which the shared fixture turns into a failure, so every
 * other spec also checks that the policy does not block the app.
 */
test("pages: nonce CSP on every script, framing denied, HSTS and the other headers", async ({ page }) => {
  const res = await page.goto("/en");
  const h = res!.headers();
  const csp = h["content-security-policy"]!;
  const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  expect(nonce, "script-src carries a per-request nonce").toBeTruthy();
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("'strict-dynamic'");
  expect(csp).not.toContain("'unsafe-eval'");
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("base-uri 'self'");
  expect(csp).toContain("connect-src 'self'");
  expect(h["x-frame-options"]).toBe("DENY");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(h["strict-transport-security"]).toContain("max-age=");
  expect(h["permissions-policy"]).toContain("camera=()");
  expect(h["cross-origin-opener-policy"]).toBe("same-origin");
  // Every script element carries the nonce (no inline script runs without it).
  const scripts = await page.locator("script").evaluateAll((els) => els.map((e) => (e as HTMLScriptElement).nonce));
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.every((n) => n === nonce)).toBe(true);
  // A second request gets a different nonce.
  const again = await page.request.get("/en");
  expect(again.headers()["content-security-policy"]).not.toContain(nonce!);
});

test("API responses: no-content CSP and nosniff", async ({ page }) => {
  const res = await page.request.get("/api/health");
  expect(res.headers()["content-security-policy"]).toContain("default-src 'none'");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
});
