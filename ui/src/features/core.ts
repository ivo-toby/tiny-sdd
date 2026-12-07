import type { LoopProject } from '../review/ports.js';
import type { ReviewRun } from '../review/reviewer.js';
import { fail, ok, type Result } from '../result.js';
import type { ChangeListEntry, ChangeStatus } from '../tinysdd/change-types.js';
import type { ThreadHost } from './threads.js';
import { unsupported, type SupportState } from './support.js';
import type { FeatureHost } from './step-kit.js';
import type { StoredInterview } from './interview-store.js';
import { emptyFeature, type StoredFeature } from './store.js';

const FEATURE_ID = /^[a-z0-9][a-z0-9_-]*$/u;
const MAX_ID = 100;

/** A change id as the CLI accepts it: lowercase letters, digits, `-` and `_`. Checked here so nothing odd reaches the CLI or a path. */
export function isFeatureId(value: string): boolean {
  return FEATURE_ID.test(value) && value.length <= MAX_ID;
}

export interface ListCache {
  readonly entries: readonly ChangeListEntry[];
  readonly readAt: string;
}

export interface Prepared {
  readonly project: LoopProject;
  readonly key: string;
  readonly status: ChangeStatus;
  readonly support: SupportState;
}

/** What an operator action needs of the engine that holds the features. */
export interface Core extends FeatureHost, ThreadHost {
  /** The project, the CLI's support, and one `change status` of the feature. */
  prepare(projectId: string, featureId: string): Promise<Result<Prepared>>;
  /** The feature's record, or an empty one that is saved with the first change. */
  record(projectId: string, featureId: string): StoredFeature;
  /** Starts the writer on an open comment thread. */
  kick(project: LoopProject, key: string, featureId: string, threadId: string): void;
  request(projectId: string): void;
  /** Records the digest as a version of the document when it differs from the newest one. */
  observe(key: string, doc: 'brief' | 'design' | 'slices', digest: string | null, cause: 'observed' | 'writer' | 'proposal'): void;
  runOf(key: string, doc: 'brief' | 'design' | 'slices'): ReviewRun | undefined;
  /** The last `change list` the loop read for the project. */
  listOf(projectId: string): ListCache | undefined;
  /** The stored interviews (#259): an interview has no feature yet, so it lives beside the features. */
  interview(projectId: string, id: string): StoredInterview | undefined;
  interviews(projectId: string): readonly StoredInterview[];
  /** Replaces the interview, stamps it and saves it. */
  putInterview(next: StoredInterview): StoredInterview;
  /** Forgets the interview and removes its files. */
  dropInterview(projectId: string, id: string): Result<void>;
  setInterviewRun(projectId: string, id: string, run: ReviewRun | undefined): void;
  interviewRun(projectId: string, id: string): ReviewRun | undefined;
}

export function noProject(): Result<never> {
  return fail('PROJECT_NOT_FOUND', 'No registered project has that id.');
}

export function blank(projectId: string, featureId: string, now: string): StoredFeature {
  return emptyFeature(projectId, featureId, now);
}

export { ok, unsupported };
