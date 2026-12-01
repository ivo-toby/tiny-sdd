import type { Task } from '../../../src/api/contract.js';
import type { ReviewLoopView, ReviewSettingsView, TaskReviewData } from '../../../src/api/review-contract.js';
import type { Failure } from '../api.js';
import { el, mono, muted, pillEl } from '../dom.js';
import { helpButton, helpHeading } from '../help.js';
import { appliableLaunchOf, type ProjectView } from '../model.js';
import { dismissReviewNotice, reviewRun, reviewUi, stopLoop } from '../review-state.js';
import { isLoopActive, loopLabel, verificationLine } from '../review-model.js';
import type { Pill } from '../rows.js';
import { roundEl } from './review-rounds.js';
import { keepLive, liveKey } from './review-live.js';

const TITLE = 'Review loop';

function loopPill(loop: ReviewLoopView): Pill {
  const label = loopLabel(loop) ?? loop.state.replace('_', ' ');
  if (isLoopActive(loop)) {
    return { tone: 'running', label };
  }
  if (loop.mode === 'loop' && (loop.state === 'clean' || loop.state === 'limit' || loop.state === 'failed')) {
    return { tone: 'turn', label };
  }
  return { tone: loop.state === 'accepted' ? 'ok' : 'muted', label };
}

function reviewerName(settings: ReviewSettingsView): string {
  return settings.reviewer === null ? 'no reviewer set' : `${settings.reviewer.provider}/${settings.reviewer.model}`;
}

function summaryNodes(loop: ReviewLoopView, settings: ReviewSettingsView): Node[] {
  return [
    el('p', { class: 'review-state' }, pillEl(loopPill(loop)), ' ', muted(`threshold ${loop.threshold} · at most ${String(loop.maxRounds)} rounds · reviewer `), mono(reviewerName(settings), 'muted'), ' ', helpButton('review-threshold'), ' ', helpButton('review-classes')),
    loop.reason === null ? null : el('p', { class: 'review-reason' }, `${loop.reason.message} `, mono(loop.reason.code, 'muted')),
    loop.verification === null ? null : el('p', { class: loop.verification.status === 'passed' ? 'muted' : 'review-reason', 'data-key': 'review-verification' }, verificationLine(loop.verification)),
    loop.autoAccept.note === null ? null : el('p', { class: 'muted' }, loop.autoAccept.note),
    loop.mode === 'manual' ? el('p', { class: 'muted' }, 'A review started by hand. It records nothing in the project except its report.') : null,
  ].filter((node) => node !== null);
}

function settingsNote(settings: ReviewSettingsView, loop: ReviewLoopView | null): Node | null {
  if (settings.problem !== null) {
    return el('p', { class: 'review-problem' }, `${settings.problem.message} `, mono(settings.problem.code, 'muted'));
  }
  return !settings.enabled && loop === null ? el('p', { class: 'muted' }, 'The review loop is off for this project. Switch it on with review.enabled in the config.') : null;
}

function buttons(projectId: string, task: Task, view: ProjectView, data: TaskReviewData): Node | null {
  const { loop, settings } = data;
  const runId = appliableLaunchOf(view, task.id)?.runId ?? null;
  const active = loop !== null && isLoopActive(loop);
  const stop = el('button', { type: 'button', class: 'button small', 'data-key': 'review-stop' }, 'Stop review loop');
  stop.addEventListener('click', () => void stopLoop(projectId, task.id));
  const start = el('button', { type: 'button', class: 'button small', 'data-key': 'review-start', title: 'Ask the reviewer for one review of the newest finished run' }, 'Review this run');
  start.addEventListener('click', () => {
    if (runId !== null) {
      void reviewRun(projectId, task.id, runId);
    }
  });
  stop.toggleAttribute('disabled', reviewUi.busy);
  start.toggleAttribute('disabled', reviewUi.busy);
  const shown = [active ? stop : null, !active && settings.reviewer !== null && runId !== null ? start : null].filter((node) => node !== null);
  return shown.length === 0 ? null : el('div', { class: 'review-buttons' }, ...shown);
}

function noticeEl(): Node | null {
  if (reviewUi.notice === null) {
    return null;
  }
  const dismiss = el('button', { type: 'button', class: 'button ghost small' }, 'Dismiss');
  dismiss.addEventListener('click', dismissReviewNotice);
  return el('p', { class: 'file-error', role: 'alert' }, reviewUi.notice, ' ', dismiss);
}

function roundsNodes(projectId: string, taskId: string, loop: ReviewLoopView, reports: TaskReviewData['reports']): Node[] {
  const newest = loop.rounds.at(-1)?.n;
  return loop.rounds.map((round) => roundEl({ projectId, taskId }, round, round.n === newest, reports[String(round.n)]));
}

function liveKeys(projectId: string, taskId: string, loop: ReviewLoopView | null): Set<string> {
  return new Set((loop?.rounds ?? []).filter((round) => round.live).map((round) => liveKey(projectId, taskId, round.n)));
}

export interface ReviewSectionInput {
  readonly projectId: string;
  readonly task: Task;
  readonly view: ProjectView;
  readonly data: TaskReviewData | null;
  readonly error: Failure | null;
}

/** The loop of one task: its state, the rounds with their findings and report, and the two buttons. The operator's own verdict is the "Review" section. */
export function reviewLoopSection(input: ReviewSectionInput): HTMLElement | null {
  const { projectId, task, view, data, error } = input;
  keepLive(liveKeys(projectId, task.id, data?.loop ?? null));
  if (data === null) {
    return error === null ? null : el('section', { class: 'detail-section', 'aria-label': TITLE }, helpHeading(TITLE, 'review-loop'), el('p', { class: 'file-error' }, `The review cannot be shown: ${error.message} `, mono(error.code, 'muted')));
  }
  const { loop, settings } = data;
  return el(
    'section',
    { class: 'detail-section review-loop', 'aria-label': TITLE },
    helpHeading(TITLE, 'review-loop'),
    settingsNote(settings, loop),
    ...(loop === null ? [] : summaryNodes(loop, settings)),
    buttons(projectId, task, view, data),
    noticeEl(),
    ...(loop === null ? [] : roundsNodes(projectId, task.id, loop, data.reports)),
  );
}
