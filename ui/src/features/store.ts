import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSafeName } from '../conversations/index-store.js';
import { writeFileAtomic } from '../projects/registry.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import { isSeverity, type Finding, type Severity, type SeverityCounts, type Verdict } from '../review/findings.js';
import { isDocName, type DocName } from '../tinysdd/change-types.js';
import type { StoredUsage } from './usage.js';

/**
 * Where a document's loop is. Active (the daemon works on it): `writing` (the writer turn of the newest round), `reviewing` (the reviewer
 * of the newest round). Ended, each of them waits for the operator: `clean` (no finding at or above the threshold), `limit` (the round
 * limit was reached with findings at or above the threshold left), `failed` (an error, named in `reason`), `stopped` (the operator stopped it).
 */
export const DOC_LOOP_STATES = ['writing', 'reviewing', 'clean', 'limit', 'failed', 'stopped'] as const;
export type DocLoopState = (typeof DOC_LOOP_STATES)[number];

export function isActiveDocState(state: DocLoopState): boolean {
  return state === 'writing' || state === 'reviewing';
}

export interface Reason {
  readonly code: string;
  readonly message: string;
  /** The files the writer changed outside the change's folder (`FEATURE_OUTSIDE_WRITE`). */
  readonly paths?: readonly string[];
}

export type TurnState = 'running' | 'done' | 'failed' | 'stopped' | 'skipped';

export interface StoredWriterTurn {
  readonly state: TurnState;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  /** The model that wrote, as `provider/model`. */
  readonly model: string;
  /** How often the writer was started for this turn; a restart starts it again. */
  readonly attempts: number;
  readonly digestBefore: string | null;
  readonly digestAfter: string | null;
  /** The files of the document whose bytes the turn changed, project-relative. */
  readonly changed: readonly string[];
  /** The findings the operator sent that this turn was given. */
  readonly sent: readonly QueuedFinding[];
  /** What git saw changed outside the change's folder before the first attempt of this turn, as path to hash; a later attempt compares against it. */
  readonly guard: Readonly<Record<string, string>> | null;
  readonly failure: Reason | null;
  /** Feature test files outside the change's folder that this turn wrote and the guard accepted (slices only). */
  readonly tests?: readonly string[];
}

export interface StoredValidation {
  readonly ok: boolean;
  /** The CLI's own refusal code and message when the document does not pass its validator. */
  readonly code: string | null;
  readonly message: string | null;
}

export type ReviewState = 'pending' | 'reviewing' | 'done' | 'failed' | 'stopped' | 'skipped';

export interface StoredReview {
  readonly state: ReviewState;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** The model that reviewed, as `provider/model`. */
  readonly reviewer: string;
  readonly attempts: number;
  /** The digest of the bytes the reviewer was given. */
  readonly digest: string | null;
  readonly verdict: Verdict | null;
  readonly summary: string | null;
  readonly findings: readonly Finding[];
  readonly counts: SeverityCounts | null;
  readonly reportPath: string | null;
  readonly failure: Reason | null;
  /** Set when this check only confirms an earlier one: the round whose findings it judges. Its "new" findings ask for no round. */
  readonly confirms?: number;
}

export type Decision = 'sent' | 'left';

export interface StoredRound {
  readonly n: number;
  readonly startedAt: string;
  readonly writer: StoredWriterTurn;
  /** The validator's answer after the writer's turn; null until the turn ended. */
  readonly validation: StoredValidation | null;
  readonly review: StoredReview;
  /** What the operator did with findings of this round: sent to the writer or left alone. */
  readonly decisions: Readonly<Record<string, Decision>>;
}

/** A finding the operator sent to the writer, waiting for the writer's next turn. */
export interface QueuedFinding {
  readonly round: number;
  readonly id: string;
}

export interface StoredDocLoop {
  readonly doc: DocName;
  readonly state: DocLoopState;
  readonly threshold: Severity;
  /** Rounds one run may take; "another round" raises it to what is needed. */
  readonly maxRounds: number;
  /** The number of the round before this run's first; `n - runStart` rounds are used. */
  readonly runStart: number;
  /** What the operator asked for when the run started (the idea for a brief). */
  readonly instruction: string | null;
  /** The operator's note of the latest "another round". */
  readonly note: string | null;
  readonly reason: Reason | null;
  readonly rounds: readonly StoredRound[];
  readonly queued: readonly QueuedFinding[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ThreadState = 'open' | 'answering' | 'proposed' | 'noted' | 'taken' | 'rejected' | 'resolved' | 'failed';
export type ProposalState = 'proposed' | 'taken' | 'rejected' | 'superseded';

export interface StoredProposal {
  readonly id: string;
  readonly file: string;
  /** The text the quote stood for; it must occur exactly once in the file when the proposal is taken. */
  readonly old: string;
  readonly new: string;
  readonly explanation: string;
  /** The document's digest when the writer started to answer. */
  readonly digest: string;
  readonly at: string;
  readonly state: ProposalState;
}

export interface ThreadMessage {
  readonly role: 'operator' | 'writer';
  readonly text: string;
  readonly at: string;
}

export interface StoredThread {
  readonly id: string;
  readonly doc: DocName;
  /** Project-relative path of one file of the document. */
  readonly file: string;
  readonly quote: string;
  /** The document's digest when the operator commented. */
  readonly digest: string;
  readonly state: ThreadState;
  readonly messages: readonly ThreadMessage[];
  readonly proposals: readonly StoredProposal[];
  /** How often the writer was started for the newest question. */
  readonly attempts: number;
  readonly failure: Reason | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredVersion {
  readonly n: number;
  readonly digest: string;
  readonly at: string;
  /** What the daemon saw when it recorded it: the first sight, a writer turn, a taken proposal. */
  readonly cause: 'observed' | 'writer' | 'proposal';
}

export interface StoredFeature {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly featureId: string;
  readonly docs: Readonly<Partial<Record<DocName, StoredDocLoop>>>;
  readonly threads: readonly StoredThread[];
  readonly versions: Readonly<Partial<Record<DocName, readonly StoredVersion[]>>>;
  /** What each model turn of the feature used (#273); older records have none. */
  readonly usage?: readonly StoredUsage[];
  readonly updatedAt: string;
}

const SCHEMA_VERSION = 1;
const PRIVATE_DIR_MODE = 0o700;
const NAME_BYTES = 12;
const FEATURES_FOLDER = 'features';
const MAX_VERSIONS = 200;

export function featuresFolder(dataDir: string, projectId: string): string {
  return join(dataDir, FEATURES_FOLDER, projectId);
}

function digestName(featureId: string): string {
  return createHash('sha256').update(featureId).digest('hex').slice(0, NAME_BYTES * 2);
}

function featureFile(dataDir: string, projectId: string, featureId: string): string {
  return join(featuresFolder(dataDir, projectId), 'state', `${digestName(featureId)}.json`);
}

/** The session file of one Pi process of a feature; `part` names which. */
export function featureSessionFile(dataDir: string, projectId: string, featureId: string, part: string): string {
  return join(featuresFolder(dataDir, projectId), 'sessions', `${digestName(featureId).slice(0, NAME_BYTES)}-${part}.jsonl`);
}

export function emptyFeature(projectId: string, featureId: string, now: string): StoredFeature {
  return { schemaVersion: SCHEMA_VERSION, projectId, featureId, docs: {}, threads: [], versions: {}, updatedAt: now };
}

function isDocLoop(value: unknown): boolean {
  return isRecord(value) && typeof value['doc'] === 'string' && isDocName(value['doc']) && typeof value['state'] === 'string' && DOC_LOOP_STATES.some((state) => state === value['state']) && isSeverity(value['threshold']) && Array.isArray(value['rounds']) && Array.isArray(value['queued']);
}

function isFeature(value: unknown): value is StoredFeature {
  if (!isRecord(value) || value['schemaVersion'] !== SCHEMA_VERSION || typeof value['projectId'] !== 'string' || typeof value['featureId'] !== 'string') {
    return false;
  }
  const docs = value['docs'];
  return isRecord(docs) && Object.values(docs).every(isDocLoop) && Array.isArray(value['threads']) && isRecord(value['versions']);
}

/** Every stored feature of the project; a file that cannot be read is reported and skipped, never deleted. */
export function loadFeatures(dataDir: string, projectId: string): Result<{ readonly features: StoredFeature[]; readonly skipped: string[] }> {
  if (!isSafeName(projectId)) {
    return fail('PROJECT_NOT_FOUND', 'This project id cannot hold features.');
  }
  const folder = join(featuresFolder(dataDir, projectId), 'state');
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith('.json'));
  } catch (error) {
    return errnoCode(error) === 'ENOENT' ? ok({ features: [], skipped: [] }) : fail('FEATURE_IO', `Cannot read ${folder}: ${describeError(error)}`);
  }
  const features: StoredFeature[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(folder, name), 'utf8'));
      if (isFeature(parsed)) {
        features.push(parsed);
      } else {
        skipped.push(name);
      }
    } catch {
      skipped.push(name);
    }
  }
  return ok({ features, skipped });
}

export function saveFeature(dataDir: string, feature: StoredFeature): Result<void> {
  const file = featureFile(dataDir, feature.projectId, feature.featureId);
  try {
    mkdirSync(join(featuresFolder(dataDir, feature.projectId), 'state'), { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileAtomic(file, `${JSON.stringify(feature, null, 2)}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('FEATURE_IO', `Cannot write ${file}: ${describeError(error)}`);
  }
}

/** The versions of a document with the digest recorded; the same digest as the newest one adds nothing. */
export function withVersion(feature: StoredFeature, doc: DocName, seen: Omit<StoredVersion, 'n'>): StoredFeature {
  const { digest } = seen;
  const known = feature.versions[doc] ?? [];
  if (known.at(-1)?.digest === digest) {
    return feature;
  }
  const next: StoredVersion = { n: (known.at(-1)?.n ?? 0) + 1, ...seen };
  return { ...feature, versions: { ...feature.versions, [doc]: [...known, next].slice(-MAX_VERSIONS) } };
}
