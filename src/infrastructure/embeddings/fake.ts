import { createHash } from "node:crypto";
import type { EmbeddingKind, EmbeddingProvider, EmbeddingResult } from "./types";

/**
 * Deterministic, network-free embeddings (APP_PROFILE=fake).
 * Same text -> same unit vector. Not semantically meaningful.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  readonly id = "fake";
  readonly model = "fake-hash-embedding";

  constructor(readonly dimensions: number) {}

  async embed(texts: string[], _kind: EmbeddingKind): Promise<EmbeddingResult> {
    const vectors = texts.map((text) => this.vectorFor(text));
    const tokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
    return { vectors, usage: { tokens } };
  }

  private vectorFor(text: string): number[] {
    const out = new Array<number>(this.dimensions);
    let block = createHash("sha256").update(text).digest();
    let offset = 0;
    for (let i = 0; i < this.dimensions; i++) {
      if (offset + 2 > block.length) {
        block = createHash("sha256").update(block).digest();
        offset = 0;
      }
      out[i] = block.readUInt16BE(offset) / 65535 - 0.5;
      offset += 2;
    }
    const norm = Math.hypot(...out) || 1;
    return out.map((v) => v / norm);
  }
}
