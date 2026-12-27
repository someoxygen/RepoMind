import type { RepositoryMetadata, RepositorySource } from "./types";
import { RepositoryNotFoundError } from "./types";

/** In-memory repository source for tests and APP_PROFILE=fake. A repo may hold several commits. */
export class FakeRepositorySource implements RepositorySource {
  readonly id = "fake";

  private readonly repos = new Map<string, { metadata: RepositoryMetadata; archives: Map<string, Uint8Array> }>();

  /** Adds a commit; the last added commit becomes the default branch head. */
  add(metadata: RepositoryMetadata, archive: Uint8Array = new Uint8Array()): void {
    const k = key(metadata.owner, metadata.name);
    const repo = this.repos.get(k) ?? { metadata, archives: new Map<string, Uint8Array>() };
    repo.metadata = metadata;
    repo.archives.set(metadata.commitSha, archive);
    this.repos.set(k, repo);
  }

  async getMetadata(owner: string, name: string): Promise<RepositoryMetadata> {
    const repo = this.repos.get(key(owner, name));
    if (!repo) throw new RepositoryNotFoundError();
    return repo.metadata;
  }

  async fetchArchive(owner: string, name: string, commitSha: string): Promise<ReadableStream<Uint8Array>> {
    const bytes = this.repos.get(key(owner, name))?.archives.get(commitSha);
    if (!bytes) throw new RepositoryNotFoundError();
    return new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  }
}

const key = (owner: string, name: string) => `${owner.toLowerCase()}/${name.toLowerCase()}`;
