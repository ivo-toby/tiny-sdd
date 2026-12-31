import type { Task } from '../../src/api/contract.js';
import type { ReviewLoopSummary } from '../../src/api/review-contract.js';
import { isRetired, modelOf, type ProjectView } from './model.js';
import { plural } from './format.js';
import { loopOf } from './review-model.js';
import { hasReviewer, reviewSettings } from './stage-model.js';

/** A piece of a sentence; a name (a worker, a model, a task) is shown stronger than the words around it. */
export interface Segment {
  readonly text: string;
  readonly strong?: boolean;
}

export type FactLine = readonly Segment[];

const plain = (text: string): Segment => ({ text });
const name = (text: string): Segment => ({ text, strong: true });

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const MINUTES_ONLY_BELOW = 90;
const TYPICAL_RUNS = 5;
/** A run that took longer than this is not a basis for "about how long it takes": it was left standing, or its times are wrong. */
const HOURS_PER_DAY = 24;
const LONGEST_BASIS_MS = HOURS_PER_DAY * MINUTES_PER_HOUR * MS_PER_MINUTE;

/** `under a minute`, `2 min`, `1 h 20 min`: a duration rounded the way a person says it. */
export function roughDuration(milliseconds: number): string {
  const minutes = Math.round(milliseconds / MS_PER_MINUTE);
  if (milliseconds < MS_PER_MINUTE / 2) {
    return 'under a minute';
  }
  if (minutes < MINUTES_ONLY_BELOW) {
    return `${String(Math.max(1, minutes))} min`;
  }
  const rest = minutes % MINUTES_PER_HOUR;
  return `${String(Math.floor(minutes / MINUTES_PER_HOUR))} h${rest === 0 ? '' : ` ${String(rest)} min`}`;
}

export interface WorkerChoice {
  /** The name the task prefers, or the only worker the project has; null when the CLI will pick its default. */
  readonly name: string | null;
  readonly model: string | null;
}

export function workerOf(view: ProjectView, task: Task): WorkerChoice {
  const names = Object.keys(view.workers);
  const defaultName = names.find((name) => view.workers[name]?.isDefault === true) ?? (names.length === 1 ? (names[0] ?? null) : null);
  const chosen = task.worker ?? defaultName;
  return { name: chosen, model: modelOf(view, chosen) };
}

export interface RunTime {
  /** How many earlier completed runs of this worker in this project the figure rests on. */
  readonly runs: number;
  readonly medianMs: number;
}

/** How long this worker took on its newest completed runs in this project; null without one, so no duration is ever guessed. */
export function typicalRunTime(view: ProjectView, worker: string | null): RunTime | null {
  if (worker === null) {
    return null;
  }
  const took = view.launches
    .filter((launch) => launch.worker === worker && launch.state === 'finished' && launch.outcome === 'completed' && launch.finishedAt !== null)
    .toSorted((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, TYPICAL_RUNS)
    .map((launch) => Date.parse(launch.finishedAt ?? '') - Date.parse(launch.startedAt))
    .filter((span) => Number.isFinite(span) && span > 0 && span <= LONGEST_BASIS_MS)
    .toSorted((a, b) => a - b);
  const middle = Math.floor(took.length / 2);
  const median = took.length % 2 === 1 ? took[middle] : ((took[middle - 1] ?? 0) + (took[middle] ?? 0)) / 2;
  return took.length === 0 || median === undefined ? null : { runs: took.length, medianMs: median };
}

function tookText(time: ReturnType<typeof typicalRunTime>): string {
  if (time === null) {
    return '';
  }
  return time.runs === 1 ? `, last time it took ${roughDuration(time.medianMs)}` : `, usually about ${roughDuration(time.medianMs)}`;
}

function workerLine(view: ProjectView, task: Task): FactLine {
  if (Object.keys(view.workers).length > 1) {
    return [plain('→ the worker you choose builds it')];
  }
  const worker = workerOf(view, task);
  const time = typicalRunTime(view, worker.name);
  const who = worker.name === null ? [plain('the default worker')] : [name(worker.name), ...(worker.model === null ? [] : [plain(` (${worker.model})`)])];
  const took = tookText(time);
  return [plain('→ '), ...who, plain(` builds it${took}`)];
}

function reviewerLine(view: ProjectView): FactLine | null {
  const settings = reviewSettings(view);
  if (settings?.enabled !== true) {
    return null;
  }
  if (settings.problem !== null) {
    return [plain('→ the review is switched on but cannot start: '), plain(settings.problem.message)];
  }
  const rounds = `up to ${plural(settings.maxRounds, 'round')}`;
  return settings.reviewer === null ? [plain(`→ a reviewer model checks it, ${rounds}`)] : [plain('→ '), name(settings.reviewer.model), plain(` reviews it, ${rounds}`)];
}

/** The tasks that can start once this one is accepted: live, not accepted, and waiting for nothing else. */
export function startsAfter(view: ProjectView, task: Task): Task[] {
  const accepted = (id: string): boolean => view.tasks.find((item) => item.id === id)?.status === 'accepted';
  return task.dependents.flatMap((id) => {
    const dependent = view.tasks.find((item) => item.id === id);
    const free = dependent !== undefined && !isRetired(dependent) && dependent.status !== 'accepted' && dependent.dependsOn.every((other) => other === task.id || accepted(other));
    return free ? [dependent] : [];
  });
}

function namesOf(tasks: readonly Task[]): Segment[] {
  return tasks.flatMap((task, index) => [...(index === 0 ? [] : [plain(index === tasks.length - 1 ? ' and ' : ', ')]), name(task.id)]);
}

function returnLine(view: ProjectView, task: Task): FactLine {
  const auto = hasReviewer(view, task) && reviewSettings(view)?.autoAccept.requested === true;
  return [plain(auto ? '→ a clean review with passing checks is accepted by itself; anything else comes back here for your OK' : '→ it comes back here for your OK')];
}

function afterwards(view: ProjectView, task: Task): FactLine | null {
  const next = startsAfter(view, task);
  return next.length === 0 ? null : [plain('→ then '), ...namesOf(next), plain(' can start')];
}

/** What happens when the operator says go: the real worker and reviewer of this project, where the result goes, what can start afterwards. */
export function goFacts(view: ProjectView, task: Task): FactLine[] {
  return [workerLine(view, task), reviewerLine(view), returnLine(view, task), afterwards(view, task)].filter((line): line is FactLine => line !== null);
}

function featureComplete(view: ProjectView, task: Task): boolean {
  if (task.feature === null) {
    return false;
  }
  const open = view.tasks.filter((item) => item.feature === task.feature && !isRetired(item) && item.status !== 'accepted');
  return open.length === 1 && open[0]?.id === task.id;
}

function unlockedLines(view: ProjectView, task: Task): FactLine[] {
  const next = startsAfter(view, task);
  const asks = next.filter((item) => item.approval?.current !== true);
  const ready = next.filter((item) => !asks.includes(item));
  const lines: FactLine[] = [];
  if (asks.length > 0) {
    lines.push([plain('→ '), ...namesOf(asks), plain(asks.length === 1 ? ' asks for your go' : ' ask for your go')]);
  }
  if (ready.length > 0) {
    lines.push([plain('→ '), ...namesOf(ready), plain(' can start')]);
  }
  return lines;
}

function featureLines(view: ProjectView, task: Task): FactLine[] {
  if (!featureComplete(view, task)) {
    return [];
  }
  return [[plain('→ feature '), name(task.feature ?? ''), plain(' is then ready to accept')]];
}

/** What happens when the operator says OK: the files, the record, and what the acceptance unlocks. */
export function okFacts(view: ProjectView, task: Task): FactLine[] {
  const applied = task.applied !== null;
  return [
    [plain(applied ? '→ the files are already in your project' : '→ the files go into your project')],
    [plain('→ this part is recorded as accepted by you')],
    ...unlockedLines(view, task),
    ...featureLines(view, task),
  ];
}

export interface ChangeSummary {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
  /** Files outside the agreed paths. */
  readonly outside: readonly string[];
  /** Some file could not be compared with the agreed paths. */
  readonly unknownScope: boolean;
}

export type OutcomeTone = 'ok' | 'bad' | 'plain';

export interface OutcomeLine {
  readonly tone: OutcomeTone;
  readonly text: string;
  /** The change's size, shown after `text` with a coloured plus and minus. */
  readonly size?: { readonly added: number; readonly removed: number };
  /** What follows the size in the same sentence. */
  readonly rest?: string;
}

/** The line as plain text, for a screen reader and for tests. */
export function lineText(line: OutcomeLine): string {
  return `${line.text}${line.size === undefined ? '' : `, +${String(line.size.added)} −${String(line.size.removed)}`}${line.rest ?? ''}`;
}

/** The run the operator is about to accept: the loop's clean run, else the newest finished one, else the applied one. */
export function runToAccept(view: ProjectView, task: Task, loop: ReviewLoopSummary | undefined): string | null {
  if (task.applied !== null) {
    return task.applied.runId;
  }
  const newest = view.launches
    .filter((launch) => launch.task === task.id && launch.state === 'finished' && launch.outcome === 'completed' && launch.runId !== null)
    .toSorted((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  return loop?.state === 'clean' ? loop.runId : (newest?.runId ?? null);
}

interface Checked {
  readonly status: 'passed' | 'failed' | 'not_run';
  readonly checks: readonly { readonly id: string; readonly outcome: string }[];
  readonly current?: boolean;
}

function passedText(total: number): string {
  if (total === 0) {
    return 'The checks passed.';
  }
  return `${total === 1 ? 'The one check passes' : `All ${String(total)} checks pass`}, run again after the worker finished.`;
}

function checksLine(verification: Checked | null): OutcomeLine {
  if (verification === null) {
    return { tone: 'plain', text: 'The checks have not been run again since the worker finished.' };
  }
  if (verification.status === 'not_run') {
    return { tone: 'plain', text: 'The checks could not be run independently of the worker.' };
  }
  const total = verification.checks.length;
  if (verification.status === 'passed') {
    const text = passedText(total);
    return verification.current === false ? { tone: 'plain', text: `${text} The files changed since: run them again.` } : { tone: 'ok', text };
  }
  const failed = verification.checks.filter((check) => check.outcome !== 'passed').map((check) => check.id);
  return { tone: 'bad', text: `${String(failed.length)} of ${String(total)} ${total === 1 ? 'check' : 'checks'} fail after the worker finished: ${failed.join(', ')}.` };
}

function fixedBefore(loop: ReviewLoopSummary): number {
  return loop.rounds.slice(0, -1).reduce((sum, round) => sum + (round.blocking ?? 0), 0);
}

function smallRemarks(loop: ReviewLoopSummary): number {
  const last = loop.rounds.at(-1);
  const counts = last?.counts ?? null;
  const above = last?.blocking ?? 0;
  const all = counts === null ? 0 : Object.values(counts).reduce((sum, count) => sum + count, 0);
  return Math.max(0, all - above);
}

function reviewLine(view: ProjectView, task: Task, loop: ReviewLoopSummary | undefined): OutcomeLine {
  if (loop?.mode !== 'loop' || loop.rounds.length === 0) {
    return { tone: 'plain', text: hasReviewer(view, task) ? 'No reviewer has looked at this yet.' : 'No second model looked at this: the decision is yours.' };
  }
  return loopOutcome(loop);
}

function loopOutcome(loop: ReviewLoopSummary): OutcomeLine {
  const rounds = plural(loop.rounds.length, 'round');
  const open = loop.rounds.at(-1)?.blocking ?? 0;
  if (loop.state === 'limit' || (loop.state === 'failed' && open > 0)) {
    return { tone: 'bad', text: `The reviewer still sees ${plural(open, 'problem')} after ${rounds}.` };
  }
  if (loop.state === 'failed') {
    return { tone: 'bad', text: `The review stopped after ${rounds} without finishing.` };
  }
  return { tone: 'ok', text: `The reviewer found nothing serious in ${rounds}${fixedText(fixedBefore(loop))}${remarksText(smallRemarks(loop))}.` };
}

function fixedText(fixed: number): string {
  if (fixed <= 0) {
    return '';
  }
  return `; ${plural(fixed, 'problem')} from earlier rounds ${fixed === 1 ? 'was' : 'were'} fixed`;
}

function remarksText(remarks: number): string {
  return remarks > 0 ? `; ${plural(remarks, 'small remark')} noted` : '';
}

function insideText(change: ChangeSummary): string {
  if (change.outside.length > 0) {
    return `, but ${plural(change.outside.length, 'file')} outside the agreed paths: ${change.outside.join(', ')}.`;
  }
  return change.unknownScope ? ', and the agreed paths could not be compared.' : ', all inside the agreed paths.';
}

function sizeLine(change: ChangeSummary | null): OutcomeLine | null {
  if (change === null) {
    return null;
  }
  return { tone: change.outside.length > 0 ? 'bad' : 'plain', text: `${plural(change.files, 'file')} changed`, size: { added: change.added, removed: change.removed }, rest: insideText(change) };
}

/** What came out of the work, for the card at the step where the operator accepts: checks, review, and the size of the change. */
export function outcomeLines(view: ProjectView, task: Task, change: ChangeSummary | null): OutcomeLine[] {
  const loop = loopOf(view, task.id);
  const run = runToAccept(view, task, loop);
  const measured = task.verifications.find((item) => item.runId === run) ?? null;
  const fromLoop = loop?.verification?.runId === run ? loop.verification : null;
  const lines = [checksLine(measured ?? fromLoop ?? null), reviewLine(view, task, loop), sizeLine(change)];
  return lines.filter((line): line is OutcomeLine => line !== null);
}
