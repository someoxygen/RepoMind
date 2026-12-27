import { describe, expect, it } from "vitest";
import { parseGitHubUrl } from "@/contracts/github-url";

describe("parseGitHubUrl", () => {
  it.each([
    ["https://github.com/honojs/hono", { owner: "honojs", name: "hono" }],
    ["https://github.com/scrapy/scrapy/", { owner: "scrapy", name: "scrapy" }],
    ["https://github.com/axios/axios.git", { owner: "axios", name: "axios" }],
    ["  https://github.com/a-b/c.d_e  ", { owner: "a-b", name: "c.d_e" }],
  ])("accepts %s", (input, expected) => {
    expect(parseGitHubUrl(input)).toEqual(expected);
  });

  it.each([
    "http://github.com/a/b",
    "https://www.github.com/a/b",
    "https://github.com.evil.com/a/b",
    "https://github.com:8443/a/b",
    "https://user:pass@github.com/a/b",
    "https://github.com/a",
    "https://github.com/a/b/tree/main",
    "https://github.com/a/b?x=1",
    "https://github.com/a/b#readme",
    "https://github.com/-a/b",
    "https://github.com/a--b/c",
    "https://github.com/a/..",
    "github.com/a/b",
    "javascript:alert(1)",
    "",
  ])("rejects %s", (input) => {
    expect(parseGitHubUrl(input)).toBeNull();
  });
});
