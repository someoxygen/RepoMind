import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type ArchiveLimits, PermanentIndexError, readArchive } from "@/modules/indexing";
import { buildTarGz, streamOf } from "../../scripts/lib/tar";

const LIMITS: ArchiveLimits = { maxArchiveBytes: 5 * 1024 * 1024, maxUnpackedBytes: 2 * 1024 * 1024, maxFiles: 50, maxFileBytes: 64 * 1024, maxStoredTextBytes: 1024 * 1024 };
const P = "owner-repo-abc123/";

async function read(entries: Parameters<typeof buildTarGz>[0], limits: Partial<ArchiveLimits> = {}) {
  return readArchive(streamOf(await buildTarGz(entries)), { ...LIMITS, ...limits });
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "no error";
  } catch (e) {
    return e instanceof PermanentIndexError ? e.code : `other:${(e as Error).message}`;
  }
}

describe("archive security", () => {
  it("strips the GitHub top-level folder and keeps safe files", async () => {
    const r = await read([{ name: P, type: "directory" }, { name: `${P}src/a.ts`, content: "export const a = 1;\n" }]);
    expect(r.files.map((f) => f.path)).toEqual(["src/a.ts"]);
  });

  it("rejects .. traversal, absolute paths, backslashes and second top-level folders", async () => {
    const r = await read([
      { name: `${P}ok.ts`, content: "x\n" },
      { name: `${P}../escape.ts`, content: "x\n" },
      { name: `${P}a/../../escape2.ts`, content: "x\n" },
      { name: `${P}win\\evil.ts`, content: "x\n" },
      { name: "other-root/file.ts", content: "x\n" },
      { name: "/etc/passwd", content: "x\n" },
    ]);
    expect(r.files.map((f) => f.path)).toEqual(["ok.ts"]);
    expect(r.skipped.unsafe_path).toBe(5);
  });

  it("never follows symlinks, hardlinks, devices or fifos", async () => {
    const r = await read([
      { name: `${P}ok.ts`, content: "x\n" },
      { name: `${P}link.ts`, type: "symlink", linkname: "/etc/passwd" },
      { name: `${P}hard.ts`, type: "link", linkname: `${P}ok.ts` },
      { name: `${P}dev`, type: "character-device" },
      { name: `${P}pipe`, type: "fifo" },
    ]);
    expect(r.files.map((f) => f.path)).toEqual(["ok.ts"]);
    expect(r.skipped).toMatchObject({ symlink: 1, hardlink: 1, special: 2 });
  });

  it("skips files over the per-file limit without reading them into the result", async () => {
    const r = await read([{ name: `${P}big.ts`, content: "a".repeat(70 * 1024) }]);
    expect(r.files).toHaveLength(0);
    expect(r.skipped.too_large).toBe(1);
  });

  it("stops a zip bomb by the unpacked limit (highly compressible data)", async () => {
    const entries = Array.from({ length: 40 }, (_, i) => ({ name: `${P}f${i}.txt`, content: "0".repeat(60 * 1024) }));
    const bytes = await buildTarGz(entries);
    expect(bytes.length).toBeLessThan(100 * 1024); // ~2.4 MB unpacked from a tiny archive
    expect(await code(readArchive(streamOf(bytes), LIMITS))).toBe("UNPACKED_TOO_LARGE");
  });

  it("stops by the compressed size limit while streaming", async () => {
    const random = new Uint8Array(300 * 1024).map(() => Math.floor(Math.random() * 256));
    expect(await code(read([{ name: `${P}r.bin`, content: random }], { maxArchiveBytes: 100 * 1024 }))).toBe("ARCHIVE_TOO_LARGE");
  });

  it("guards the decompressed stream even past the tar end marker", async () => {
    const tar = Buffer.from(await gunzipOf(await buildTarGz([{ name: `${P}a.ts`, content: "x\n" }])));
    const padded = gzipSync(Buffer.concat([tar, Buffer.alloc(4 * 1024 * 1024)]));
    expect(await code(readArchive(streamOf(padded), { ...LIMITS, maxUnpackedBytes: 256 * 1024 }))).toBe("UNPACKED_TOO_LARGE");
  });

  it("fails permanently when there are too many indexable files", async () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({ name: `${P}f${i}.ts`, content: `export const v${i} = ${i};\n` }));
    expect(await code(read(entries, { maxFiles: 5 }))).toBe("TOO_MANY_FILES");
  });

  it("fails permanently when stored text would exceed the limit", async () => {
    const entries = Array.from({ length: 4 }, (_, i) => ({ name: `${P}f${i}.ts`, content: `// ${"y".repeat(60)}\n`.repeat(500) }));
    expect(await code(read(entries, { maxStoredTextBytes: 100_000 }))).toBe("TEXT_TOO_LARGE");
  });

  it("reports corrupt archives as permanent ARCHIVE_INVALID", async () => {
    expect(await code(readArchive(streamOf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), LIMITS))).toBe("ARCHIVE_INVALID");
    const good = await buildTarGz([{ name: `${P}a.ts`, content: "x\n".repeat(1000) }]);
    expect(await code(readArchive(streamOf(good.subarray(0, good.length - 20)), LIMITS))).toBe("ARCHIVE_INVALID");
  });

  it("rejects control characters in names and skips binary/non-UTF-8 content", async () => {
    // (A NUL ends a name inside the tar header itself, so it cannot reach us; safeRelativePath also rejects it.)
    const r = await read([
      { name: `${P}bell\u0007.ts`, content: "x\n" },
      { name: `${P}esc\u001b[0m.ts`, content: "x\n" },
      { name: `${P}bin.dat`, content: new Uint8Array([0x41, 0x00, 0x42, 0x0a]) },
      { name: `${P}latin1.txt`, content: new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]) },
    ]);
    expect(r.files).toHaveLength(0);
    expect(r.skipped.binary).toBe(1);
    expect(r.skipped.non_utf8).toBe(1);
    expect(r.skipped.unsafe_path).toBe(2);
  });

  it("can be aborted mid-stream", async () => {
    const c = new AbortController();
    c.abort(new Error("stop"));
    const bytes = await buildTarGz([{ name: `${P}a.ts`, content: "x\n" }]);
    await expect(readArchive(streamOf(bytes), LIMITS, undefined, c.signal)).rejects.toBeTruthy();
  });
});

async function gunzipOf(bytes: Uint8Array): Promise<Uint8Array> {
  const { gunzipSync } = await import("node:zlib");
  return new Uint8Array(gunzipSync(bytes));
}
