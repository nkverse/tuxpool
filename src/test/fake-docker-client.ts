/**
 * Shared in-memory Docker client fake for launcher and Node server tests.
 * Mirrors the DockerClient boundary without touching a real Docker socket.
 */
import type {
  DockerClient,
  DockerContainer,
  DockerContainerCreateSpec,
  DockerContainerFilter,
  DockerContainerInspect,
  DockerContainerSummary,
} from "../runtime/docker-types.ts";

interface FakeContainer {
  id: string;
  spec: DockerContainerCreateSpec;
  state: string;
}

export class FakeDockerClient implements DockerClient {
  readonly containers = new Map<string, FakeContainer>();
  readonly createSpecs: DockerContainerCreateSpec[] = [];
  readonly inspectCalls: string[] = [];
  readonly started: string[] = [];
  readonly removed: Array<{ id: string; force: boolean }> = [];
  readonly listFilters: DockerContainerFilter[] = [];
  createError: Error | null = null;
  inspectError: Error | null = null;
  startError: Error | null = null;
  removeError: Error | null = null;
  listError: Error | null = null;
  private nextId = 1;

  addContainer(
    id: string,
    labels: Record<string, string>,
    state = "running",
  ): void {
    this.containers.set(id, {
      id,
      state,
      spec: { image: "seed", labels, env: [] },
    });
  }

  async createContainer(spec: DockerContainerCreateSpec): Promise<DockerContainer> {
    this.createSpecs.push(spec);
    if (this.createError !== null) throw this.createError;
    const id = `container-${this.nextId++}`;
    this.containers.set(id, { id, spec, state: "created" });
    return { id };
  }

  async inspectContainer(id: string): Promise<DockerContainerInspect | null> {
    this.inspectCalls.push(id);
    if (this.inspectError !== null) throw this.inspectError;
    const container = this.containers.get(id);
    if (container === undefined) return null;
    return {
      id,
      labels: container.spec.labels,
      state: container.state,
      running: container.state === "running",
      status: container.state,
    };
  }

  async startContainer(id: string): Promise<void> {
    if (this.startError !== null) throw this.startError;
    const container = this.containers.get(id);
    if (container === undefined) throw new Error(`No such container: ${id}`);
    this.started.push(id);
    container.state = "running";
  }

  async removeContainer(id: string, options: { force?: boolean } = {}): Promise<void> {
    if (this.removeError !== null) throw this.removeError;
    this.removed.push({ id, force: options.force === true });
    this.containers.delete(id);
  }

  async listContainers(
    filter: DockerContainerFilter = {},
  ): Promise<DockerContainerSummary[]> {
    this.listFilters.push(filter);
    if (this.listError !== null) throw this.listError;
    const wanted = filter.labels ?? [];
    return [...this.containers.values()]
      .filter((container) =>
        wanted.every((label) => {
          const separator = label.indexOf("=");
          const key = separator === -1 ? label : label.slice(0, separator);
          const expected = separator === -1 ? undefined : label.slice(separator + 1);
          const actual = container.spec.labels[key];
          return expected === undefined ? actual !== undefined : actual === expected;
        }),
      )
      .map((container) => ({
        id: container.id,
        labels: container.spec.labels,
        state: container.state,
        status: container.state,
      }));
  }
}
