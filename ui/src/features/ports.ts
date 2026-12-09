import type { HarnessFactory } from '../conversations/harness.js';
import type { ControllerConfig } from '../conversations/settings.js';
import type { ReviewConfig, ReviewerConfig } from '../review/settings.js';
import type { LoopProjects } from '../review/ports.js';
import type { TinysddClient } from '../tinysdd/client.js';
import type { SupportProbe } from './support.js';

/** The commands the document loop may run, each the CLI's own; the CLI decides. */
export type FeatureClient = Pick<TinysddClient, 'changeList' | 'changeStatus' | 'changeNew' | 'changeApprove' | 'changeSkip' | 'changeRegister' | 'usageRecord'>;

/** The settings the loop reads at use time, so a saved value applies to the next run. */
export interface FeatureConfig {
  readonly controller: () => ControllerConfig | undefined;
  readonly documentReviewer: ReviewerConfig;
  readonly review: ReviewConfig;
}

export interface FeatureDeps {
  readonly dataDir: string;
  readonly client: FeatureClient;
  readonly support: SupportProbe;
  readonly projects: LoopProjects;
  readonly factory: HarnessFactory;
  /** The writer's system prompt addition. */
  readonly writerPromptFile: string;
  /** The document reviewer's system prompt addition. */
  readonly reviewerPromptFile: string;
  /** The interviewer's system prompt addition. */
  readonly interviewPromptFile: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly config: FeatureConfig;
  readonly now: () => Date;
  readonly announce: (line: string) => void;
  /** Overrides the time limit of the writer and of the reviewer; for tests. */
  readonly runTimeoutMs?: number;
  /** Skip the check that the tinysdd skill folder exists; for tests that have no skill. */
  readonly skipSkillCheck?: boolean;
  /** Home directory for the default skill path; for tests. */
  readonly home?: string;
}
