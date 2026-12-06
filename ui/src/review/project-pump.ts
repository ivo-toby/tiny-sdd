import type { LoopProject, LoopProjects } from './ports.js';

const DEFAULT_TICK_MS = 5000;

export interface PumpOptions {
  readonly projects: LoopProjects;
  /** Looks at one project; never has to catch, the pump reports a rejection through `announce`. */
  readonly pass: (project: LoopProject) => Promise<void>;
  readonly announce: (line: string) => void;
  /** Names the loop in the line `announce` gets for a failed pass. */
  readonly label: string;
  readonly tickMs?: number;
}

/**
 * The part of a loop engine that does not depend on what it loops over: it follows the projects (a change of a snapshot, and a tick as a
 * safety net) and runs one pass at a time per project; a request during a pass makes exactly one more pass. The review loop and the
 * document loop each give it their own pass.
 */
export class ProjectPump {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly dirty = new Set<string>();
  private readonly subscriptions = new Map<string, { project: LoopProject; off: () => void }>();
  private timer: NodeJS.Timeout | undefined;
  private shut = false;

  constructor(private readonly options: PumpOptions) {}

  get closed(): boolean {
    return this.shut;
  }

  start(): void {
    this.tick();
    this.timer = setInterval(() => {
      this.tick();
    }, this.options.tickMs ?? DEFAULT_TICK_MS);
    this.timer.unref();
  }

  /** Stops following; passes already running finish (see `settled`). */
  shutdown(): void {
    this.shut = true;
    clearInterval(this.timer);
    for (const sub of this.subscriptions.values()) {
      sub.off();
    }
    this.subscriptions.clear();
  }

  /** Resolves when every running pass has ended. */
  async settled(): Promise<void> {
    await Promise.all([...this.chains.values()]);
  }

  request(projectId: string): void {
    if (this.shut) {
      return;
    }
    this.dirty.add(projectId);
    if (!this.chains.has(projectId)) {
      this.chains.set(projectId, this.drain(projectId));
    }
  }

  /** Resolves when the project's queued work is done; for tests. */
  idle(projectId: string): Promise<void> {
    return this.chains.get(projectId) ?? Promise.resolve();
  }

  private tick(): void {
    const live = new Set<string>();
    for (const project of this.options.projects.list()) {
      const id = project.ref.id;
      live.add(id);
      if (this.subscriptions.get(id)?.project !== project) {
        this.subscriptions.get(id)?.off();
        this.subscriptions.set(id, { project, off: project.subscribe(() => { this.request(id); }) });
      }
      this.request(id);
    }
    for (const [id, sub] of [...this.subscriptions]) {
      if (!live.has(id)) {
        sub.off();
        this.subscriptions.delete(id);
      }
    }
  }

  private async drain(projectId: string): Promise<void> {
    try {
      while (this.dirty.delete(projectId) && !this.shut) {
        const project = this.options.projects.get(projectId);
        if (project !== undefined) {
          await this.options.pass(project).catch((error: unknown) => {
            this.options.announce(`${this.options.label} of ${projectId}: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
      }
    } finally {
      this.chains.delete(projectId);
      if (this.dirty.has(projectId)) {
        this.request(projectId);
      }
    }
  }
}
