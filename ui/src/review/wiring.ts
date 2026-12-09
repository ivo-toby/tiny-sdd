import { createAgentHarnessFactory } from '../conversations/harness-factory.js';
import type { HarnessFactory } from '../conversations/harness.js';
import type { HubProject, ProjectHub } from '../projects/hub.js';
import { createTinysddClient } from '../tinysdd/client.js';
import { createReviewEngine, type ReviewEngine } from './engine.js';
import { type EngineDeps, type LoopClient, type LoopProject, type LoopProjects } from './ports.js';
import type { ReviewConfig, ReviewerConfig } from './settings.js';

const CLIENT_TIMEOUT_MS = 30_000;

export interface ReviewWiring {
  readonly hub: ProjectHub;
  readonly dataDir: string;
  readonly binaryPath: string;
  readonly reviewer?: ReviewerConfig | undefined;
  readonly review?: ReviewConfig | undefined;
  /** Read at every use instead of `reviewer` and `review`, so a saved setting applies to the next review. */
  readonly config?: EngineDeps['config'];
  /** The reviewer's system prompt addition. */
  readonly promptFile: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly factory?: HarnessFactory;
  readonly client?: LoopClient;
  readonly announce?: (line: string) => void;
  readonly now?: () => Date;
  readonly reviewTimeoutMs?: number;
}

type Available = Extract<HubProject, { available: true }>;

function adapt(project: Available): LoopProject {
  return {
    ref: project.ref,
    snapshot: () => project.state.snapshot(),
    refresh: () => project.state.refresh(),
    announce: (part = 'reviews') => {
      project.events.append([part]);
    },
    subscribe: (listener) =>
      project.state.subscribe(() => {
        listener();
      }),
  };
}

/** The hub's readable projects as the loop sees them; the adapter of one project is kept while the hub keeps it. */
export function hubProjects(hub: ProjectHub): LoopProjects {
  const adapters = new WeakMap<Available, LoopProject>();
  const adapted = (project: HubProject): LoopProject | undefined => {
    if (!project.available) {
      return undefined;
    }
    const known = adapters.get(project) ?? adapt(project);
    adapters.set(project, known);
    return known;
  };
  return {
    list: () => hub.list().flatMap((project) => adapted(project) ?? []),
    get: (id) => {
      const project = hub.get(id);
      return project === undefined ? undefined : adapted(project);
    },
  };
}

export function createReviewService(wiring: ReviewWiring): ReviewEngine {
  return createReviewEngine({
    dataDir: wiring.dataDir,
    client: wiring.client ?? createTinysddClient({ binary: wiring.binaryPath, timeoutMs: CLIENT_TIMEOUT_MS }),
    projects: hubProjects(wiring.hub),
    factory: wiring.factory ?? createAgentHarnessFactory(),
    promptFile: wiring.promptFile,
    env: wiring.env ?? process.env,
    config: wiring.config ?? { reviewer: wiring.reviewer ?? {}, review: wiring.review ?? {} },
    now: wiring.now ?? (() => new Date()),
    announce: wiring.announce ?? (() => undefined),
    ...(wiring.reviewTimeoutMs === undefined ? {} : { reviewTimeoutMs: wiring.reviewTimeoutMs }),
  });
}
