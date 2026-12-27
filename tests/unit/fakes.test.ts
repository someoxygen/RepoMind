import { describe, expect, it } from "vitest";
import { FakeEmbeddingProvider } from "@/infrastructure/embeddings";
import { FakeRepositorySource, RepositoryNotFoundError } from "@/infrastructure/github";
import { FakeLlmProvider } from "@/infrastructure/llm";

describe("FakeEmbeddingProvider", () => {
  it("is deterministic, unit-length and has the configured dimension", async () => {
    const p = new FakeEmbeddingProvider(1024);
    const a = await p.embed(["hello", "world"], "document");
    const b = await p.embed(["hello"], "query");
    expect(a.vectors).toHaveLength(2);
    expect(a.vectors[0]).toHaveLength(1024);
    expect(a.vectors[0]).toEqual(b.vectors[0]);
    expect(a.vectors[0]).not.toEqual(a.vectors[1]);
    expect(Math.hypot(...(a.vectors[0] ?? []))).toBeCloseTo(1, 6);
  });
});

describe("FakeLlmProvider", () => {
  it("streams labelled fake text and then usage", async () => {
    const llm = new FakeLlmProvider();
    const events = [];
    for await (const e of llm.stream({ model: "gemini-4-hydrogen", system: "s", messages: [{ role: "user", content: "q" }], maxOutputTokens: 10 })) {
      events.push(e);
    }
    const text = events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
    expect(text.startsWith("[fake]")).toBe(true);
    expect(events.at(-1)?.type).toBe("done");
    expect(llm.calls).toHaveLength(1);
  });

  it("stops with an 'aborted' error when cancelled, like the real provider", async () => {
    const controller = new AbortController();
    controller.abort();
    const llm = new FakeLlmProvider();
    const events: unknown[] = [];
    await expect(
      (async () => {
        for await (const e of llm.stream({ model: "m", system: "", messages: [], maxOutputTokens: 1, signal: controller.signal })) events.push(e);
      })(),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(events).toHaveLength(0);
  });
});

describe("FakeRepositorySource", () => {
  it("returns metadata case-insensitively and rejects unknown repos", async () => {
    const src = new FakeRepositorySource();
    src.add({ owner: "Acme", name: "Lib", description: null, licenseSpdx: "MIT", defaultBranch: "main", commitSha: "abc" });
    expect((await src.getMetadata("acme", "lib")).commitSha).toBe("abc");
    await expect(src.getMetadata("x", "y")).rejects.toBeInstanceOf(RepositoryNotFoundError);
    await expect(src.fetchArchive("acme", "lib", "other-sha")).rejects.toBeInstanceOf(RepositoryNotFoundError);
  });
});
