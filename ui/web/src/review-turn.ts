import type { Task } from '../../src/api/contract.js';
import type { ReviewLoopSummary } from '../../src/api/review-contract.js';
import type { ProjectView } from './model.js';
import { isLoopHeld, loopOf, roundsWord, verificationLine } from './review-model.js';
import type { TurnItem } from './turn.js';

type Common = Pick<TurnItem, 'taskId' | 'feature' | 'command'>;

function cleanDetail(loop: ReviewLoopSummary, task: Task): string {
  const { verification } = loop;
  const base = loop.autoAccept.note ?? `Nothing at or above ${loop.threshold} is open in ${task.id}. Check the candidate, apply it, then record accepted.`;
  return verification === null ? base : `${verificationLine(verification)} ${base}`;
}

function cleanItem(loop: ReviewLoopSummary, task: Task, common: Common): TurnItem {
  const unverified = loop.verification !== null && loop.verification.status !== 'passed';
  return {
    ...common,
    key: `review-clean:${task.id}:${loop.runId}`,
    kind: 'review-clean',
    title: `Review finished clean after ${roundsWord(loop.rounds.length)}${unverified ? ', but the independent checks did not pass' : ''}: accept?`,
    detail: cleanDetail(loop, task),
  };
}

function limitItem(loop: ReviewLoopSummary, task: Task, common: Common): TurnItem {
  const open = loop.rounds.at(-1)?.blocking ?? 0;
  return {
    ...common,
    key: `review-limit:${task.id}:${loop.runId}`,
    kind: 'review-limit',
    title: `Round limit reached for ${task.id} after ${roundsWord(loop.rounds.length)}`,
    detail: `${String(open)} ${open === 1 ? 'finding' : 'findings'} at or above ${loop.threshold} still open. Read the report of the last round, then decide.`,
  };
}

function failedItem(loop: ReviewLoopSummary, task: Task, common: Common): TurnItem {
  return {
    ...common,
    key: `review-failed:${task.id}:${loop.runId}:${String(loop.round)}`,
    kind: 'review-failed',
    title: `The review of ${task.id} failed`,
    detail: loop.reason?.message ?? 'The loop stopped without a reason.',
  };
}

const BUILD = { clean: cleanItem, limit: limitItem, failed: failedItem };

/**
 * The "Your turn" item of a loop that ended at the operator. It stands in for the plain apply/review item
 * of the same task and keeps its command, so the operator still does the same next step, now with the loop's story.
 */
export function loopItem(view: ProjectView, task: Task, base: TurnItem | undefined, statusCommand: string): TurnItem | undefined {
  const loop = loopOf(view, task.id);
  if (loop === undefined || !isLoopHeld(loop) || loop.state === 'accepted') {
    return undefined;
  }
  const common = { taskId: task.id, feature: task.feature, command: base?.command ?? statusCommand };
  return loop.state === 'clean' || loop.state === 'limit' || loop.state === 'failed' ? BUILD[loop.state](loop, task, common) : undefined;
}
