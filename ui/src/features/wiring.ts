import { fileURLToPath } from 'node:url';
import { createAgentHarnessFactory } from '../conversations/harness-factory.js';
import type { HarnessFactory } from '../conversations/harness.js';
import type { ProjectHub } from '../projects/hub.js';
import { hubProjects } from '../review/wiring.js';
import { createTinysddClient } from '../tinysdd/client.js';
import { FeatureEngine } from './engine.js';
import type { FeatureClient, FeatureConfig, FeatureDeps } from './ports.js';
import { createSupportProbe } from './support.js';

const CLIENT_TIMEOUT_MS = 30_000;
const INTERVIEW_PROMPT = fileURLToPath(new URL('./interview-prompt.md', import.meta.url));

export interface FeatureWiring {
  readonly hub: ProjectHub;
  readonly dataDir: string;
  readonly binary: { readonly path: string; readonly version: string };
  /** Read at every use, so a saved setting applies to the next run. */
  readonly config: FeatureConfig;
  readonly writerPromptFile: string;
  readonly reviewerPromptFile: string;
  /** Default: the interview prompt next to this file. */
  readonly interviewPromptFile?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly factory?: HarnessFactory;
  readonly client?: FeatureClient;
  readonly announce?: (line: string) => void;
  readonly now?: () => Date;
  readonly runTimeoutMs?: number;
  readonly skipSkillCheck?: boolean;
  readonly home?: string;
  readonly retryMs?: number;
}

function interviewPrompt(wiring: FeatureWiring): string {
  return wiring.interviewPromptFile ?? INTERVIEW_PROMPT;
}

export function createFeatureService(wiring: FeatureWiring): FeatureEngine {
  const client = createTinysddClient({ binary: wiring.binary.path, timeoutMs: CLIENT_TIMEOUT_MS });
  const deps: FeatureDeps = {
    dataDir: wiring.dataDir,
    client: wiring.client ?? client,
    support: createSupportProbe({ client, binary: wiring.binary, ...(wiring.retryMs === undefined ? {} : { retryMs: wiring.retryMs }) }),
    projects: hubProjects(wiring.hub),
    factory: wiring.factory ?? createAgentHarnessFactory(),
    writerPromptFile: wiring.writerPromptFile,
    reviewerPromptFile: wiring.reviewerPromptFile,
    interviewPromptFile: interviewPrompt(wiring),
    env: wiring.env ?? process.env,
    config: wiring.config,
    now: wiring.now ?? (() => new Date()),
    announce: wiring.announce ?? (() => undefined),
    ...(wiring.runTimeoutMs === undefined ? {} : { runTimeoutMs: wiring.runTimeoutMs }),
    ...(wiring.skipSkillCheck === undefined ? {} : { skipSkillCheck: wiring.skipSkillCheck }),
    ...(wiring.home === undefined ? {} : { home: wiring.home }),
  };
  return new FeatureEngine(deps);
}
