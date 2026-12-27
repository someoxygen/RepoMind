import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import { extract } from "tar-stream";
import { type SkipReason, classifyContent, classifyPath, detectLanguage, safeRelativePath } from "../filter";
import { PermanentIndexError } from "../errors";
import { countLines, decodeText } from "../text";

export interface ArchiveLimits {
  maxArchiveBytes: number;
  maxUnpackedBytes: number;
  maxFiles: number;
  maxFileBytes: number;
  maxStoredTextBytes: number;
}

export interface ExtractedFile {
  path: string;
  language: string;
  content: string;
  lineCount: number;
  sizeBytes: number;
}

export interface ArchiveResult {
  files: ExtractedFile[];
  skipped: Partial<Record<SkipReason, number>>;
  /** A few example paths per reason, for the indexing screen (no content). */
  skippedExamples: Partial<Record<SkipReason, string[]>>;
  archiveBytes: number;
  unpackedBytes: number;
}

const EXAMPLES_PER_REASON = 5;

/**
 * Streams a GitHub .tar.gz in memory (never to disk) and returns the files to
 * index. Defences (spec §12, plan §7.7):
 * - compressed and unpacked byte limits are enforced while streaming, from
 *   tar headers, before an entry's bytes are read (zip bombs stop early);
 * - symlinks, hardlinks and device/fifo entries are never followed;
 * - absolute paths, `..`, backslashes and NUL bytes are rejected;
 * - every member must sit under the single top-level folder GitHub creates.
 */
export async function readArchive(
  source: ReadableStream<Uint8Array> | Readable,
  limits: ArchiveLimits,
  onProgress?: (archiveBytes: number) => void,
  signal?: AbortSignal,
): Promise<ArchiveResult> {
  const files: ExtractedFile[] = [];
  const skipped: ArchiveResult["skipped"] = {};
  const skippedExamples: ArchiveResult["skippedExamples"] = {};
  let archiveBytes = 0;
  let unpackedBytes = 0;
  let storedBytes = 0;
  let prefix: string | null = null;
  /** First limit violation; it wins over follow-up stream errors such as "Premature close". */
  let fatal: PermanentIndexError | null = null;
  const fail = (code: string) => (fatal ??= new PermanentIndexError(code));

  const skip = (reason: SkipReason, path: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
    const list = (skippedExamples[reason] ??= []);
    if (list.length < EXAMPLES_PER_REASON) list.push(path);
  };

  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      archiveBytes += chunk.length;
      if (archiveBytes > limits.maxArchiveBytes) return cb(fail("ARCHIVE_TOO_LARGE"));
      onProgress?.(archiveBytes);
      cb(null, chunk);
    },
  });

  // utf-8 is tar-stream's default filename encoding (see extract.js); invalid sequences surface as U+FFFD and are rejected by safeRelativePath.
  // Second guard on the decompressed stream itself (tar padding, headers, data
  // after the end-of-archive marker): headers alone could under-report.
  let gunzippedBytes = 0;
  // Headers and padding cost at most ~1 KiB per entry; 10% + 1 MiB covers real repositories.
  const maxGunzipped = Math.floor(limits.maxUnpackedBytes * 1.1) + 1024 * 1024;
  const inflatedCounter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      gunzippedBytes += chunk.length;
      if (gunzippedBytes > maxGunzipped) return cb(fail("UNPACKED_TOO_LARGE"));
      cb(null, chunk);
    },
  });

  const tar = extract();
  tar.on("entry", (header, stream, next) => {
    const drain = (error?: Error) => {
      if (error) {
        stream.destroy();
        next(error);
        return;
      }
      stream.on("end", () => next());
      stream.resume();
    };

    // pax and GNU long-name headers are consumed inside tar-stream (extract.js) and never reach this handler.
    const size = header.size ?? 0;
    unpackedBytes += size;
    if (unpackedBytes > limits.maxUnpackedBytes) return drain(fail("UNPACKED_TOO_LARGE"));

    const raw = header.name.replace(/\/+$/, "");
    const slash = raw.indexOf("/");
    const top = slash === -1 ? raw : raw.slice(0, slash);
    prefix ??= top;
    const relative = slash === -1 ? "" : raw.slice(slash + 1);

    if (header.type === "directory") return drain();
    if (top !== prefix || relative === "") {
      skip("unsafe_path", raw);
      return drain();
    }
    const path = safeRelativePath(relative);
    if (!path) {
      skip("unsafe_path", relative);
      return drain();
    }
    if (header.type === "symlink") {
      skip("symlink", path);
      return drain();
    }
    if (header.type === "link") {
      skip("hardlink", path);
      return drain();
    }
    if (header.type !== "file" && header.type !== "contiguous-file") {
      skip("special", path);
      return drain();
    }

    const pathReason = classifyPath(path);
    if (pathReason) {
      skip(pathReason, path);
      return drain();
    }
    if (size > limits.maxFileBytes) {
      skip("too_large", path);
      return drain();
    }

    const parts: Buffer[] = [];
    stream.on("data", (b: unknown) => parts.push(b as Buffer));
    stream.on("error", (e) => next(e));
    stream.on("end", () => {
      const bytes = Buffer.concat(parts);
      const text = decodeText(bytes);
      if (text === null) {
        skip(bytes.includes(0) ? "binary" : "non_utf8", path);
        return next();
      }
      const reason = classifyContent(text, bytes.length);
      if (reason) {
        skip(reason, path);
        return next();
      }
      if (files.length + 1 > limits.maxFiles) return next(fail("TOO_MANY_FILES"));
      storedBytes += Buffer.byteLength(text);
      if (storedBytes > limits.maxStoredTextBytes) return next(fail("TEXT_TOO_LARGE"));
      files.push({ path, language: detectLanguage(path), content: text, lineCount: countLines(text), sizeBytes: bytes.length });
      next();
    });
  });

  const input = source instanceof Readable ? source : Readable.fromWeb(source as WebReadableStream<Uint8Array>);
  try {
    await pipeline(input, counter, createGunzip(), inflatedCounter, tar, signal ? { signal } : {});
  } catch (error) {
    if (fatal) throw fatal;
    if (error instanceof PermanentIndexError || signal?.aborted) throw error;
    // Corrupt gzip/tar is a property of the archive: retrying will not help.
    // Anything else (e.g. a dropped connection) is transient and retried.
    if (isCorruptArchive(error)) throw new PermanentIndexError("ARCHIVE_INVALID");
    throw error;
  }

  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skipped, skippedExamples, archiveBytes, unpackedBytes };
}

function isCorruptArchive(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code ?? "";
  return code.startsWith("Z_") || /invalid tar header|unexpected end of data|incorrect header check|invalid (block type|distance|stored block)/i.test(error.message);
}
