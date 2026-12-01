import type { ReviewClass, ReviewFinding, ReviewReportError, ReviewReportText, ReviewRoundView } from '../../../src/api/review-contract.js';
import { el, mono, muted, pillEl } from '../dom.js';
import { formatTimestamp } from '../format.js';
import { renderMarkdown } from '../markdown/dom.js';
import type { Pill } from '../rows.js';
import { liveNode } from './review-live.js';

export type Report = ReviewReportText | ReviewReportError;

const CLASSES: readonly ReviewClass[] = ['P0', 'P1', 'P2', 'P3', 'P4'];

/** One class as a pill; P0 and P1 are bad, P2 is strong and neutral, P3 and P4 are muted. Never amber: amber means the operator must act. */
export function classPill(name: ReviewClass, count?: number): HTMLSpanElement {
  return el('span', { class: `pill pill-class pill-class-${name}`, title: `Class ${name}` }, count === undefined ? name : `${name} ${String(count)}`);
}

function countsEl(round: ReviewRoundView): Node | null {
  const counts = round.counts;
  if (counts === null) {
    return null;
  }
  const shown = CLASSES.filter((name) => counts[name] > 0);
  return el('span', { class: 'review-counts' }, ...(shown.length === 0 ? [muted('no findings')] : shown.map((name) => classPill(name, counts[name]))));
}

const STATE_PILLS: Readonly<Record<ReviewRoundView['state'], Pill>> = {
  reviewing: { tone: 'running', label: 'reviewing' },
  done: { tone: 'muted', label: 'done' },
  failed: { tone: 'blocked', label: 'failed' },
  stopped: { tone: 'muted', label: 'stopped' },
};

function fact(name: string, text: string): HTMLParagraphElement {
  return el('p', { class: 'finding-text' }, el('span', { class: 'muted' }, `${name}: `), text);
}

function placeOf(file: string, line: number | null): string {
  return line === null ? file : `${file}:${String(line)}`;
}

function findingEl(finding: ReviewFinding): HTMLLIElement {
  const where = finding.file === null ? null : mono(placeOf(finding.file, finding.line), 'finding-where');
  return el(
    'li',
    { class: 'finding' },
    el('div', { class: 'finding-head' }, classPill(finding.class), where, el('strong', { class: 'finding-title' }, finding.title)),
    fact('Wrong', finding.wrong),
    fact('Expected', finding.expected),
    fact('Why', finding.why),
  );
}

function reportEl(report: Report | undefined): Node | null {
  if (report === undefined) {
    return null;
  }
  if ('error' in report) {
    return el('p', { class: 'file-error' }, `The report ${report.path} cannot be shown: ${report.error.message} `, mono(report.error.code, 'muted'));
  }
  return el('div', { class: 'review-report' }, el('p', { class: 'file-path' }, mono(report.path)), renderMarkdown(report.text), report.truncated ? muted('The report is longer than the page shows.') : null);
}

function bodyOf(projectId: string, taskId: string, round: ReviewRoundView, report: Report | undefined): Node[] {
  return [
    round.summary === null ? null : el('p', { class: 'review-summary' }, round.summary),
    round.failure === null ? null : el('p', { class: 'file-error' }, `${round.failure.message} `, mono(round.failure.code, 'muted')),
    round.findings.length === 0 ? null : el('ul', { class: 'finding-list' }, ...round.findings.map(findingEl)),
    round.live ? liveNode(projectId, taskId, round.n) : null,
    reportEl(report),
  ].filter((node) => node !== null);
}

const toggled = new Map<string, boolean>();

/** One round as a disclosure: the newest starts open, and what the operator opened or closed stays so across redraws. */
export function roundEl(where: { readonly projectId: string; readonly taskId: string }, round: ReviewRoundView, newest: boolean, report: Report | undefined): HTMLDetailsElement {
  const { projectId, taskId } = where;
  const key = `${projectId}/${taskId}/${String(round.n)}`;
  const details = el(
    'details',
    { class: 'review-round', ...(toggled.get(key) ?? newest ? { open: '' } : {}) },
    el('summary', {}, el('strong', {}, `Round ${String(round.n)}`), ' ', pillEl(STATE_PILLS[round.state]), ' ', countsEl(round), ' ', mono(round.reviewer, 'muted'), ' ', muted(formatTimestamp(round.startedAt))),
    ...bodyOf(projectId, taskId, round, report),
  );
  details.addEventListener('toggle', () => {
    toggled.set(key, details.open);
  });
  return details;
}
