import { describe, expect, it } from "vitest";
import { backoffSeconds, indexVersion, remainingStages } from "@/modules/indexing";

describe("remainingStages", () => {
  it("starts from the beginning when nothing is done", () => {
    expect(remainingStages(null)).toEqual(["downloading", "parsing", "embedding", "analyzing"]);
  });
  it("resumes after the last completed stage", () => {
    expect(remainingStages("parsing")).toEqual(["embedding", "analyzing"]);
    expect(remainingStages("analyzing")).toEqual([]);
  });
});

describe("backoffSeconds", () => {
  it("grows exponentially", () => {
    expect([1, 2, 3].map(backoffSeconds)).toEqual([5, 10, 20]);
  });
});

describe("indexVersion", () => {
  it("encodes provider, model, dimensions and chunker", () => {
    expect(indexVersion({ id: "cloudflare", model: "@cf/baai/bge-m3", dimensions: 1024 })).toBe(
      "v1|cloudflare:@cf/baai/bge-m3|1024|chunker-v2",
    );
  });
});
