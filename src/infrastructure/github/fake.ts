import type { RepositoryMetadata, RepositorySource } from "./types";
import { RepositoryNotFoundError } from "./types";

/** In-memory repository source for tests and APP_PROFILE=fake. */
export class FakeRepositorySource implements RepositorySource {
  readonly id = "fake";

  constructor(private readonly repos: Map<string, { metadata: RepositoryMetadata; archive: Uint8Array }> = new Map()) {}

  add(metadata: RepositoryMetadata, archive: Uint8Array = new Uint8Array()): void {
    this.repos.set(key(metadata.owner, metadata.name), { metadata, archive });
  }

  async getMetadata(owner: string, name: string): Promise<RepositoryMetadata> {
    const repo = this.repos.get(key(owner, name));
    if (!repo) throw new RepositoryNotFoundError();
    return repo.metadata;
  }

  async fetchArchive(owner: string, name: string, commitSha: string): Promise<ReadableStream<Uint8Array>> {
    const repo = this.repos.get(key(owner, name));
    if (!repo || repo.metadata.commitSha !== commitSha) throw new RepositoryNotFoundError();
    const bytes = repo.archive;
    return new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  }
}

const key = (owner: string, name: string) => `${owner.toLowerCase()}/${name.toLowerCase()}`;
