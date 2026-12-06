import type { ReviewSettingsView } from '../../src/api/review-contract.js';
import { featuresWithChanges } from './diff/subject.js';
import { featuresNavCount, waitingDocuments } from './features-model.js';
import { firstDifference, isActive, type ProjectView } from './model.js';
import { stageSummary, taskRows, type Tone } from './rows.js';
import { turnItems, yourTurnCount } from './turn.js';

const THOUSAND = 1000;
const MILLION = 1_000_000;
const ONE_DECIMAL_BELOW = 10;

/** `950`, `4.1k`, `412k`, `1.2M`: a token count short enough for a navigation entry. */
export function compactNumber(value: number): string {
  if (value < THOUSAND) {
    return String(value);
  }
  const [scaled, unit] = value < MILLION ? [value / THOUSAND, 'k'] : [value / MILLION, 'M'];
  const text = scaled < ONE_DECIMAL_BELOW ? scaled.toFixed(1).replace(/\.0$/u, '') : String(Math.round(scaled));
  return `${text}${unit}`;
}

export interface TokenTotal {
  /** The sum of every count that is known. */
  readonly known: number;
  /** At least one source did not report its number, so the real total is higher. */
  readonly partial: boolean;
}

/** All tokens of the project, strong model and workers. An UNKNOWN is never counted as zero: it makes the total partial. */
export function tokenTotal(view: Pick<ProjectView, 'usage'>): TokenTotal {
  let known = 0;
  let partial = false;
  for (const totals of Object.values(view.usage)) {
    for (const metrics of [totals.frontier, totals.local]) {
      if (metrics.totalTokens === 'UNKNOWN') {
        partial = true;
        known += metrics.knownSubtotals['totalTokens'] ?? 0;
      } else {
        known += metrics.totalTokens;
      }
    }
  }
  return { known, partial };
}

/** `412k`, or `412k+` when some number was not reported; null when nothing is recorded. */
export function tokenText(view: Pick<ProjectView, 'usage'>): string | null {
  if (Object.keys(view.usage).length === 0) {
    return null;
  }
  const { known, partial } = tokenTotal(view);
  if (known === 0 && partial) {
    return 'unknown';
  }
  return `${compactNumber(known)}${partial ? '+' : ''}`;
}

export type CountTone = 'turn' | 'live' | 'quiet';

export interface NavCount {
  readonly text: string;
  readonly tone: CountTone;
}

/** The count beside a navigation entry; absent where there is nothing to say. */
export type NavCounts = Readonly<Record<'inbox' | 'features' | 'tasks' | 'runs' | 'conversations' | 'changes' | 'usage', NavCount | null>>;

/** What waits for the operator: every item of the inbox except a hint that something is blocked. */
export function inboxCount(view: ProjectView): number {
  return yourTurnCount(turnItems(view)) + waitingDocuments(view.documentLoop);
}

function runsCount(live: number, total: number): NavCount | null {
  if (live > 0) {
    return { text: `${String(live)} live`, tone: 'live' };
  }
  return total === 0 ? null : { text: String(total), tone: 'quiet' };
}

export function navCounts(view: ProjectView | null, conversationCount: number | null): NavCounts {
  const conversations: NavCount | null = conversationCount === null ? null : { text: String(conversationCount), tone: 'quiet' };
  if (view === null) {
    return { inbox: null, features: null, tasks: null, runs: null, conversations, changes: null, usage: null };
  }
  const waiting = inboxCount(view);
  const live = view.launches.filter(isActive).length;
  const accepted = view.tasks.filter((task) => task.status === 'accepted').length;
  const features = featuresWithChanges(view.tasks).length;
  const tokens = tokenText(view);
  return {
    inbox: waiting === 0 ? null : { text: String(waiting), tone: 'turn' },
    features: featuresNavCount(view.documentLoop),
    tasks: view.tasks.length === 0 ? null : { text: `${String(accepted)}/${String(view.tasks.length)}`, tone: 'quiet' },
    runs: runsCount(live, view.launches.length),
    conversations,
    changes: features === 0 ? null : { text: String(features), tone: 'quiet' },
    usage: tokens === null ? null : { text: tokens, tone: 'quiet' },
  };
}

/** The sentence under the inbox heading. */
export function inboxLead(view: ProjectView): string {
  const waiting = inboxCount(view);
  if (waiting === 0) {
    return 'Nothing waits for you.';
  }
  return `${waiting === 1 ? 'One thing waits' : `${String(waiting)} things wait`} for you. Everything else runs by itself.`;
}

export interface PipelineChip {
  readonly taskId: string;
  readonly tone: Tone;
  readonly label: string;
}

/** Every task as a chip, in the order the tasks run (the project's task order), so the strip reads as a pipeline. */
export function pipelineChips(view: ProjectView): PipelineChip[] {
  return taskRows(view)
    .toSorted((a, b) => firstDifference(a.task.order - b.task.order, a.task.id.localeCompare(b.task.id)))
    .map((row) => ({ taskId: row.task.id, tone: row.pill.tone, label: row.pill.label }));
}

/** `3 accepted · 1 running · 2 waiting for you`; empty when the project has no tasks. */
export function pipelineSummary(view: ProjectView): string {
  return stageSummary(taskRows(view))
    .map((stage) => `${String(stage.count)} ${stage.label}`)
    .join(' · ');
}

export interface StatusFacts {
  readonly project: string;
  /** Where the project lives, for a tooltip. */
  readonly path: string;
  /** `feature name` or `3 features`; null for a project without features. */
  readonly feature: string | null;
  /** `review loop on · ≥ P2 · max 3` or `review loop off`; null when the daemon sent no review settings. */
  readonly review: string | null;
  readonly autoAccept: string | null;
  readonly tokens: string | null;
}

function featureText(view: ProjectView): string | null {
  const features = [...new Set(view.tasks.flatMap((task) => (task.feature === null ? [] : [task.feature])))];
  const [first] = features;
  if (first === undefined) {
    return null;
  }
  return features.length === 1 ? `feature ${first}` : `${String(features.length)} features`;
}

function autoAcceptText(settings: ReviewSettingsView): string {
  return settings.autoAccept.requested ? 'auto-accept on' : 'auto-accept off';
}

function reviewText(settings: ReviewSettingsView): string {
  return settings.enabled ? `review loop on · ≥ ${settings.threshold} · max ${String(settings.maxRounds)}` : 'review loop off';
}

export function statusFacts(name: string, view: ProjectView): StatusFacts {
  const tokens = tokenText(view);
  const settings = view.review?.settings;
  return {
    project: name,
    path: view.path,
    feature: featureText(view),
    review: settings === undefined ? null : reviewText(settings),
    autoAccept: settings === undefined ? null : autoAcceptText(settings),
    tokens: tokens === null ? null : `tokens ${tokens}`,
  };
}
