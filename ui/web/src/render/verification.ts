import type { Launch, Task, TaskVerification, TaskVerificationCheck } from '../../../src/api/contract.js';
import { verifyPlan } from '../actions.js';
import { el, mono, muted, pillEl } from '../dom.js';
import { formatTimestamp } from '../format.js';
import type { Pill } from '../rows.js';
import { actionControl } from './action-control.js';

const LABELS: Readonly<Record<string, string>> = { passed: 'passed', failed: 'failed', timed_out: 'timed out', cancelled: 'cancelled' };

export function checkPill(outcome: string): Pill {
  return { tone: outcome === 'passed' ? 'ok' : 'blocked', label: LABELS[outcome] ?? outcome };
}

/** The verification of one run: passed or failed, and whether it still matches the candidate, the checks and the approval. */
export function verificationPills(verification: TaskVerification): (Node | string)[] {
  const result: Pill = verification.status === 'passed' ? { tone: 'ok', label: 'checks passed' } : { tone: 'blocked', label: 'checks failed' };
  const currency: Pill = verification.current ? { tone: 'ok', label: 'current' } : { tone: 'stale', label: `stale: ${verification.staleReasons.join(', ')}` };
  return [pillEl(result), ' ', pillEl(currency)];
}

function checkRow(check: TaskVerificationCheck): Node {
  const exit = check.exitCode === null ? '' : `exit ${String(check.exitCode)}, `;
  return el(
    'li',
    { class: 'verify-check' },
    el('p', {}, mono(check.id), ' ', pillEl(checkPill(check.outcome)), ' ', muted(`${exit}${String(check.durationMs)} ms${check.truncated ? ', output cut' : ''}`)),
    check.tail === '' ? null : el('pre', { class: 'verify-tail mono' }, check.tail),
  );
}

const toggled = new Map<string, boolean>();

/** The checks of one run as a disclosure; what the operator opened stays open when the panel is redrawn. */
function resultNodes(projectId: string, taskId: string, verification: TaskVerification): Node[] {
  const key = `${projectId}/${taskId}/${verification.runId}`;
  const details = el('details', { class: 'verify-details', ...(toggled.get(key) === true ? { open: '' } : {}) }, el('summary', {}, summaryText(verification)), el('ul', { class: 'verify-checks' }, ...verification.checks.map(checkRow)));
  details.addEventListener('toggle', () => {
    toggled.set(key, details.open);
  });
  return [el('p', {}, ...verificationPills(verification), ' ', muted(formatTimestamp(verification.verifiedAt))), details];
}

function summaryText(verification: TaskVerification): string {
  const count = verification.checks.length;
  const noun = count === 1 ? 'check' : 'checks';
  return `${String(count)} ${noun}`;
}

/** What the run row says about checks: the result with its per-check output (text only), and the Verify button. */
export function verificationCell(projectId: string, task: Task, launch: Launch): HTMLElement {
  const runId = launch.runId;
  const completed = launch.state === 'finished' && launch.outcome === 'completed' && runId !== null;
  const verification = runId === null ? undefined : task.verifications.find((item) => item.runId === runId);
  return el(
    'td',
    { 'data-label': 'Checks', class: 'c-verify' },
    ...(verification === undefined ? [muted(completed ? 'not verified' : '–')] : resultNodes(projectId, task.id, verification)),
    completed ? actionControl(projectId, verifyPlan(task, runId, verification !== undefined)) : null,
  );
}
