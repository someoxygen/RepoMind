import { z } from "zod";
import type { RepositoryMetadata, RepositorySource } from "./types";
import { RepositoryNotFoundError } from "./types";

/**
 * GitHub REST source. Every outbound URL is built here from a validated
 * owner/name; user input is never fetched directly (SSRF, spec §12).
 * Unauthenticated: 60 requests/hour/IP; with a no-scope fine-grained PAT: 5,000.
 */
const API = "https://api.github.com";
/** The only host a tarball redirect may point to. */
export const ARCHIVE_HOST = "codeload.github.com";
const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;

const repoSchema = z.object({
  name: z.string(),
  owner: z.object({ login: z.string() }),
  description: z.string().nullable(),
  private: z.boolean(),
  default_branch: z.string(),
  license: z.object({ spdx_id: z.string().nullable() }).nullable(),
});

export class GitHubRateLimitError extends Error {
  constructor(public readonly resetAt: Date | null) {
    super("GitHub rate limit exceeded");
    this.name = "GitHubRateLimitError";
  }
}

export class GitHubError extends Error {
  constructor(public readonly status: number) {
    super(`GitHub request failed (HTTP ${status})`);
    this.name = "GitHubError";
  }
}

export class GitHubRepositorySource implements RepositorySource {
  readonly id = "github";

  constructor(
    private readonly token: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private headers(accept: string): Record<string, string> {
    return {
      accept,
      "user-agent": "repomind",
      "x-github-api-version": "2022-11-28",
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private async get(path: string, accept: string, signal?: AbortSignal): Promise<Response> {
    const res = await this.fetchImpl(`${API}${path}`, { headers: this.headers(accept), signal, redirect: "manual" });
    if (res.status === 404) throw new RepositoryNotFoundError();
    if (res.status === 403 || res.status === 429) {
      if (res.headers.get("x-ratelimit-remaining") === "0" || res.status === 429) {
        const reset = Number(res.headers.get("x-ratelimit-reset"));
        throw new GitHubRateLimitError(Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : null);
      }
    }
    return res;
  }

  async getMetadata(owner: string, name: string, signal?: AbortSignal): Promise<RepositoryMetadata> {
    assertSegment(owner);
    assertSegment(name);
    const res = await this.get(`/repos/${owner}/${name}`, "application/vnd.github+json", signal);
    if (!res.ok) throw new GitHubError(res.status);
    const repo = repoSchema.parse(await res.json());
    // Private repos are out of scope; GitHub returns 404 without auth anyway.
    if (repo.private) throw new RepositoryNotFoundError();

    assertSegment(repo.default_branch.replaceAll("/", "-"));
    const shaRes = await this.get(
      `/repos/${repo.owner.login}/${repo.name}/commits/${encodeURIComponent(repo.default_branch)}`,
      "application/vnd.github.sha",
      signal,
    );
    if (!shaRes.ok) throw new GitHubError(shaRes.status);
    const sha = (await shaRes.text()).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new GitHubError(shaRes.status);

    const license = repo.license?.spdx_id;
    return {
      owner: repo.owner.login,
      name: repo.name,
      description: repo.description,
      licenseSpdx: license && license !== "NOASSERTION" ? license : null,
      defaultBranch: repo.default_branch,
      commitSha: sha,
    };
  }

  async fetchArchive(owner: string, name: string, commitSha: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    assertSegment(owner);
    assertSegment(name);
    if (!/^[0-9a-f]{40}$/.test(commitSha)) throw new Error("commit SHA must be 40 hex chars");

    const res = await this.get(`/repos/${owner}/${name}/tarball/${commitSha}`, "application/vnd.github+json", signal);
    if (res.status !== 302 && res.status !== 301) throw new GitHubError(res.status);
    const location = res.headers.get("location");
    const target = location ? safeArchiveUrl(location) : null;
    if (!target) throw new GitHubError(res.status);

    // The redirect target carries its own token; do not forward ours.
    const archive = await this.fetchImpl(target, { headers: { "user-agent": "repomind" }, signal, redirect: "error" });
    if (!archive.ok || !archive.body) throw new GitHubError(archive.status);
    return archive.body;
  }
}

/** Accepts only https://codeload.github.com/... (plan §3.4). */
export function safeArchiveUrl(location: string): string | null {
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== ARCHIVE_HOST || url.port !== "" || url.username || url.password) return null;
  return url.toString();
}

function assertSegment(value: string): void {
  if (!SAFE_SEGMENT.test(value) || value === "." || value === "..") throw new Error("unsafe path segment");
}
