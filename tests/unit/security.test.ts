import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { clientIp } from "@/app/api/_lib/http";
import { AnswerMarkdown, safeUrl } from "@/app/[locale]/snapshots/[id]/answer-markdown";
import { parseGitHubUrl } from "@/contracts/github-url";
import { parseEnv } from "@/infrastructure/config";
import { GitHubError, GitHubRepositorySource, safeArchiveUrl } from "@/infrastructure/github";
import { regionDecision } from "@/modules/usage";

/** Stage 5 security review: SSRF, forged IP/country headers, XSS. */

const req = (headers: Record<string, string>) => new Request("https://repomind.example/api/x", { headers });
const base = { APP_PROFILE: "fake", DATABASE_URL: "postgres://u:p@localhost:5432/db" };

describe("forged client IP headers", () => {
  it("without a trusted proxy, X-Forwarded-For / X-Real-IP never pick the rate-limit bucket", () => {
    const a = clientIp(req({ "x-forwarded-for": "203.0.113.1" }), "none");
    const b = clientIp(req({ "x-forwarded-for": "203.0.113.2, 10.0.0.1", "x-real-ip": "198.51.100.7" }), "none");
    const c = clientIp(req({}), "none");
    expect(new Set([a, b, c]).size).toBe(1);
  });
  it("behind Northflank only X-Envoy-External-Address is read; X-Forwarded-For and X-Real-IP never are", () => {
    expect(clientIp(req({ "x-envoy-external-address": "198.51.100.7", "x-forwarded-for": "203.0.113.1", "x-real-ip": "203.0.113.2" }), "northflank")).toBe("198.51.100.7");
    // A client-sent X-Forwarded-For alone buys no bucket of its own.
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.1, 10.0.0.1" }), "northflank")).toBe("unknown");
    expect(clientIp(req({ "x-real-ip": "203.0.113.9" }), "northflank")).toBe("unknown");
    expect(clientIp(req({ "x-envoy-external-address": "<script>" }), "northflank")).toBe("unknown");
    expect(clientIp(req({ "x-envoy-external-address": "2001:db8::1" }), "northflank")).toBe("2001:db8::1");
    expect(clientIp(req({}), "northflank")).toBe("unknown");
  });
  it("production needs the trusted proxy and REGION_CHECK=strict", () => {
    const prod = { ...base, APP_PROFILE: "free", DEPLOY_ENV: "production", REGION_CHECK: "strict", INDEXING_ENABLED: "false", PUBLIC_BASE_URL: "https://repomind.example", IP_HASH_SECRET: "x".repeat(32), DATABASE_URL: "postgres://u:p@db.example:5432/db" };
    expect(() => parseEnv({ ...prod, TRUSTED_PROXY: "none" })).toThrow(/TRUSTED_PROXY/);
    expect(() => parseEnv({ ...prod, TRUSTED_PROXY: "northflank" })).not.toThrow();
    expect(() => parseEnv({ ...prod, TRUSTED_PROXY: "northflank", REGION_CHECK: "header" })).toThrow(/REGION_CHECK=header is not allowed in production/);
  });
});

describe("forged country header", () => {
  it.each([
    ["TR, DE", "unknown_country"],
    ["TR;DE", "unknown_country"],
    ["tr\u0000", "unknown_country"],
    ["T1", "unknown_country"],
    ["XX", "unknown_country"],
    ["EU", "unknown_country"],
    ["", "unknown_country"],
    [" de ", "blocked_country"],
    ["gb", "blocked_country"],
    ["CH", "blocked_country"],
  ])("%j -> refused (%s)", (value, reason) => {
    expect(regionDecision("header", value)).toEqual(expect.objectContaining({ allowed: false, reason }));
  });
  it("a missing header is refused, a real allowed country passes", () => {
    expect(regionDecision("header", null).allowed).toBe(false);
    expect(regionDecision("header", "TR")).toEqual({ allowed: true, country: "TR" });
  });
});

describe("SSRF", () => {
  it.each([
    "https://169.254.169.254/a/b",
    "https://localhost/a/b",
    "https://127.0.0.1/a/b",
    "https://[::1]/a/b",
    "https://github.com@evil.example/a/b",
    "https://evil.example/github.com/a/b",
    "https://github.com/%2e%2e/b",
    "https://github.com/a%2Fb/c",
    "https://github.com/a/b/../../c",
    "file:///etc/passwd",
    "https://github.com\\@evil.example/a/b",
  ])("repository URL %s is refused", (url) => {
    expect(parseGitHubUrl(url)).toBeNull();
  });

  it.each([
    "http://codeload.github.com/o/n/legacy.tar.gz/sha",
    "https://codeload.github.com.evil.example/o/n",
    "https://evil.example/codeload.github.com/o/n",
    "https://codeload.github.com:8443/o/n",
    "https://u:p@codeload.github.com/o/n",
    "https://169.254.169.254/latest/meta-data",
    "https://api.github.com/repos/o/n/tarball/sha",
    "not a url",
  ])("tarball redirect to %s is refused", (location) => {
    expect(safeArchiveUrl(location)).toBeNull();
  });

  it("follows exactly one checked redirect to codeload, without our token and without further redirects", async () => {
    const sha = "a".repeat(40);
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith("https://api.github.com/")) {
        expect(init?.redirect).toBe("manual");
        return new Response(null, { status: 302, headers: { location: `https://codeload.github.com/o/n/legacy.tar.gz/${sha}?token=short` } });
      }
      expect(u.startsWith("https://codeload.github.com/")).toBe(true);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
      return new Response(new Uint8Array([1, 2, 3]));
    });
    const source = new GitHubRepositorySource("secret-token", fetchImpl as unknown as typeof fetch);
    await source.fetchArchive("o", "n", sha);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("a tarball redirect to the metadata service is never fetched", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }));
    const source = new GitHubRepositorySource(undefined, fetchImpl as unknown as typeof fetch);
    await expect(source.fetchArchive("o", "n", "b".repeat(40))).rejects.toBeInstanceOf(GitHubError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refuses unsafe owner/name segments and SHAs before any request", async () => {
    const fetchImpl = vi.fn();
    const source = new GitHubRepositorySource(undefined, fetchImpl as unknown as typeof fetch);
    await expect(source.getMetadata("..", "n")).rejects.toThrow(/unsafe/);
    await expect(source.fetchArchive("o", "n/../../x", "c".repeat(40))).rejects.toThrow(/unsafe/);
    await expect(source.fetchArchive("o", "n", "main")).rejects.toThrow(/40 hex/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("XSS in model output", () => {
  const render = (text: string) => renderToStaticMarkup(createElement(AnswerMarkdown, { text, citations: new Map(), onCite: () => {}, citeLabel: () => "" }));
  it.each([
    "<javascript:alert(1)>",
    "[x][1]\n\n[1]: javascript:alert(1)",
    "[x](jav&#x61;script:alert(1))",
    "[x](&#106;avascript:alert(1))",
    "[x]( javascript:alert(1))",
    "<svg onload=alert(1)>",
    "<iframe src=https://evil.example></iframe>",
    '<a href="javascript:alert(1)">x</a>',
    "```html\n</code><script>alert(1)</script>\n```",
  ])("%j renders without script, handlers or dangerous links", (text) => {
    const html = render(text);
    expect(html).not.toMatch(/<script|<svg|<iframe|onload|onerror|href="(?!https?:)[^"]*"/i);
    expect(html.toLowerCase()).not.toContain('href="javascript');
  });
  it("safeUrl refuses control characters, whitespace tricks and protocol-relative URLs", () => {
    for (const u of ["\u0001javascript:alert(1)", " javascript:alert(1)", "java\nscript:alert(1)", "//evil.example/x"]) expect(safeUrl(u)).toBe("");
    expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
  });
});
