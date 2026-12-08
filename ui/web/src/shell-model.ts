import type { ReviewSettingsView } from '../../src/api/review-contract.js';
import { waitingDocuments } from './features-model.js';
import { isActive, isRetired, type ProjectView } from './model.js';
import { boardOf, type Column } from './stage-model.js';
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
export type NavCounts = Readonly<Record<'inbox' | 'features' | 'tasks' | 'runs' | 'usage', NavCount | null>>;

/** Interviews that ask the operator a question (or failed and wait for a retry). */
export function waitingInterviews(view: Pick<ProjectView, 'documentLoop'>): number {
  return (view.documentLoop?.interviews ?? []).filter((interview) => interview.phase === 'asking').length;
}

/** What waits for the operator: every item of the inbox except a hint that something is blocked. */
export function inboxCount(view: ProjectView): number {
  return yourTurnCount(turnItems(view)) + waitingDocuments(view.documentLoop) + waitingInterviews(view);
}

/** The count beside the Features entry: how many features and ideas the project has; amber is only for the Inbox. */
function featuresCount(view: ProjectView): NavCount | null {
  const total = (view.documentLoop?.features.length ?? 0) + (view.documentLoop?.interviews.length ?? 0);
  return total === 0 ? null : { text: String(total), tone: 'quiet' };
}

function runsCount(live: number, total: number): NavCount | null {
  if (live > 0) {
    return { text: `${String(live)} live`, tone: 'live' };
  }
  return total === 0 ? null : { text: String(total), tone: 'quiet' };
}

export function navCounts(view: ProjectView | null): NavCounts {
  if (view === null) {
    return { inbox: null, features: null, tasks: null, runs: null, usage: null };
  }
  const waiting = inboxCount(view);
  const live = view.launches.filter(isActive).length;
  const accepted = view.tasks.filter((task) => task.status === 'accepted').length;
  const tokens = tokenText(view);
  return {
    inbox: waiting === 0 ? null : { text: String(waiting), tone: 'turn' },
    features: featuresCount(view),
    tasks: view.tasks.length === 0 ? null : { text: `${String(accepted)}/${String(view.tasks.length)}`, tone: 'quiet' },
    runs: runsCount(live, view.launches.length),
    usage: tokens === null ? null : { text: tokens, tone: 'quiet' },
  };
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

function countWord(count: number): string {
  return NUMBER_WORDS[count] ?? String(count);
}

/** `One part waits for your go`, `Two parts wait for your OK`: a sentence per place of the board that has parts in it. */
function placeSentence(count: number, one: string, many: string): string | null {
  if (count === 0) {
    return null;
  }
  const what = count === 1 ? `part ${one}` : `parts ${many}`;
  return `${countWord(count)} ${what}.`;
}

const PLACES: readonly { readonly column: Column; readonly one: string; readonly many: string }[] = [
  { column: 'go', one: 'waits for your go', many: 'wait for your go' },
  { column: 'ok', one: 'waits for your OK', many: 'wait for your OK' },
  { column: 'build', one: 'is being built', many: 'are being built' },
  { column: 'review', one: 'is being checked by the reviewer', many: 'are being checked by the reviewer' },
  { column: 'later', one: 'waits for another part', many: 'wait for another part' },
];

/** The sentence under the inbox heading: how far the parts are, and where the rest of them are. */
export function inboxLead(view: ProjectView): string {
  const documents = waitingDocuments(view.documentLoop);
  const columns = boardOf(view);
  const live = view.tasks.filter((task) => !isRetired(task));
  const done = live.filter((task) => task.status === 'accepted').length;
  const counts = new Map(columns.map((column) => [column.column, column.chips.length]));
  const places = PLACES.flatMap((place) => placeSentence(counts.get(place.column) ?? 0, place.one, place.many) ?? []);
  const questions = waitingInterviews(view);
  const paper = [...(documents === 0 ? [] : [`${countWord(documents)} ${documents === 1 ? 'text waits' : 'texts wait'} for you to read.`]), ...(questions === 0 ? [] : [`${countWord(questions)} ${questions === 1 ? 'question waits' : 'questions wait'} for your answer.`])];
  const progress = live.length === 0 ? [] : [`${String(done)} of ${String(live.length)} ${live.length === 1 ? 'part is' : 'parts are'} done.`];
  const all = [...progress, ...places, ...paper];
  return all.length === 0 ? 'Nothing waits for you.' : all.join(' ');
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
  const known = view.documentLoop?.features.length ?? 0;
  if (known > 0) {
    return known === 1 ? '1 feature' : `${String(known)} features`;
  }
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
