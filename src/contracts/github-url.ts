/**
 * Accepts only https://github.com/{owner}/{repo} (optionally with a trailing
 * slash or .git). Returns null for anything else. The server later builds every
 * outbound URL itself from owner/name; user input is never fetched directly.
 */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

export interface GitHubRepoRef {
  owner: string;
  name: string;
}

export function parseGitHubUrl(input: string): GitHubRepoRef | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port !== "") return null;
  if (url.username || url.password || url.search || url.hash) return null;

  const parts = url.pathname.replace(/\/+$/, "").split("/").slice(1);
  if (parts.length !== 2) return null;
  const [owner, rawName] = parts as [string, string];
  const name = rawName.endsWith(".git") ? rawName.slice(0, -4) : rawName;
  if (!OWNER.test(owner) || owner.includes("--") || !REPO.test(name) || name === "." || name === "..") return null;
  return { owner, name };
}
