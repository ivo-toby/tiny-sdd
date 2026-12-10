import { activeLaunchOf, firstDifference, isRetired, type ProjectView } from './model.js';
import { isLoopActive, loopOf } from './review-model.js';
import type { EventRow } from './run-rows.js';
import { stageOf } from './stage-model.js';

/** What a model does for a part now. */
export type WorkKind = 'build' | 'fix' | 'stopping' | 'review' | 'verify' | 'accept';

/** What can be watched: the run of a worker, or a round of the reviewer. */
export type Watch = { readonly kind: 'run'; readonly runId: string } | { readonly kind: 'review'; readonly round: number };

export interface WorkingPart {
  readonly taskId: string;
  readonly kind: WorkKind;
  /** One plain sentence: who does what. */
  readonly sentence: string;
  /** When the work began, as far as the snapshot says. */
  readonly since: string | null;
  readonly watch: Watch | null;
  /** Changes when the work is another one (a new run, a new round), so a row never shows the transcript of the one before. */
  readonly key: string;
}

const FIX_STATES = ['recording', 'starting', 'awaiting_run'];

const SENTENCES: Readonly<Record<WorkKind, string>> = {
  build: 'A worker is building this part.',
  fix: 'A worker is fixing what the reviewer found.',
  stopping: 'The worker is being stopped.',
  review: 'The reviewer is reading the result.',
  verify: 'The result is being checked.',
  accept: 'The result is being accepted by itself.',
};

function sentenceOf(kind: WorkKind, round: number): string {
  return kind === 'review' ? `The reviewer is reading the result (round ${String(round)}).` : SENTENCES[kind];
}

function markOf(watch: Watch | null): string {
  if (watch === null) {
    return 'none';
  }
  return watch.kind === 'run' ? watch.runId : `round-${String(watch.round)}`;
}

interface Work {
  readonly taskId: string;
  readonly kind: WorkKind;
  readonly round?: number;
  readonly since: string | null;
  readonly watch?: Watch;
}

function partFor(work: Work): WorkingPart {
  const watch = work.watch ?? null;
  return { taskId: work.taskId, kind: work.kind, sentence: sentenceOf(work.kind, work.round ?? 0), since: work.since, watch, key: `${work.taskId}/${work.kind}/${markOf(watch)}` };
}

function workerPart(view: ProjectView, taskId: string, fixing: boolean, updatedAt: string | null): WorkingPart | null {
  const launch = activeLaunchOf(view, taskId);
  if (launch === undefined) {
    return fixing ? partFor({ taskId, kind: 'fix', since: updatedAt }) : null;
  }
  const building: WorkKind = fixing ? 'fix' : 'build';
  const kind: WorkKind = launch.state === 'stopping' ? 'stopping' : building;
  return partFor({ taskId, kind, since: launch.startedAt, ...(launch.runId === null ? {} : { watch: { kind: 'run', runId: launch.runId } }) });
}

/** The model that works on one task now, or null when none does (a review that "starts soon" is not work yet). */
function partOf(view: ProjectView, taskId: string): WorkingPart | null {
  const loop = loopOf(view, taskId);
  if (loop === undefined || !isLoopActive(loop)) {
    return workerPart(view, taskId, false, null);
  }
  const since = loop.updatedAt;
  if (loop.state === 'reviewing') {
    return partFor({ taskId, kind: 'review', round: loop.round, since, watch: { kind: 'review', round: loop.round } });
  }
  if (loop.state === 'verifying') {
    return partFor({ taskId, kind: 'verify', since });
  }
  if (loop.state === 'applying' || loop.state === 'accepting') {
    return partFor({ taskId, kind: 'accept', since });
  }
  return workerPart(view, taskId, FIX_STATES.includes(loop.state), since);
}

/** The parts of the view that have a model working on them now, in the order the parts run. */
export function workingParts(view: ProjectView): WorkingPart[] {
  const ordered = view.tasks.filter((task) => !isRetired(task)).toSorted((a, b) => firstDifference(a.order - b.order, a.id.localeCompare(b.id)));
  return ordered.flatMap((task) => {
    const found = stageOf(view, task).tone === 'live' ? partOf(view, task.id) : null;
    return found === null ? [] : [found];
  });
}

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

/** "for 4 min", "for 1 h 05 min"; null when the time is unknown or unreadable. */
export function sinceText(since: string | null, now: number): string | null {
  const start = since === null ? Number.NaN : Date.parse(since);
  if (Number.isNaN(start)) {
    return null;
  }
  const minutes = Math.max(0, Math.floor((now - start) / MS_PER_MINUTE));
  if (minutes < 1) {
    return 'for less than a minute';
  }
  return minutes < MINUTES_PER_HOUR ? `for ${String(minutes)} min` : `for ${String(Math.floor(minutes / MINUTES_PER_HOUR))} h ${String(minutes % MINUTES_PER_HOUR).padStart(2, '0')} min`;
}

const NOW_CHARS = 90;

function clip(text: string): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length > NOW_CHARS ? `${flat.slice(0, NOW_CHARS)}…` : flat;
}

function lineFor(row: EventRow, text: string): string | null {
  if (row.tone === 'tool') {
    return `Now: using ${text}`;
  }
  if (row.tone === 'result') {
    return `Now: got a result${row.detail === null ? '' : ` from ${row.detail}`}`;
  }
  if (row.tone === 'check') {
    return `Now: ran the check ${text}`;
  }
  if (row.tone === 'outcome') {
    return 'Now: the worker has ended.';
  }
  if (row.tone === 'quiet') {
    return 'Now: thinking';
  }
  return text === '' ? null : `Now: ${text}`;
}

/** What the worker does now, from its newest row of the run; null when the row says nothing to a reader (empty text). */
export function nowOfRow(row: EventRow | null): string | null {
  if (row === null) {
    return null;
  }
  const subject = [row.summary, row.detail].filter((piece) => piece !== null && piece !== '').join(' ');
  return lineFor(row, clip(subject));
}
