/** Boundary to the code host. Only public GitHub repositories are supported. */

export interface RepositoryMetadata {
  owner: string;
  name: string;
  description: string | null;
  licenseSpdx: string | null;
  defaultBranch: string;
  commitSha: string;
}

export interface RepositorySource {
  readonly id: string;
  /** Resolves metadata and pins the default branch to a commit SHA. */
  getMetadata(owner: string, name: string, signal?: AbortSignal): Promise<RepositoryMetadata>;
  /** Streams the .tar.gz archive of exactly this commit. */
  fetchArchive(owner: string, name: string, commitSha: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>;
}

export class RepositoryNotFoundError extends Error {
  constructor() {
    super("Repository not found");
    this.name = "RepositoryNotFoundError";
  }
}
