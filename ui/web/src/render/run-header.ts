import type { Launch, RunInfoData } from '../../../src/api/contract.js';
import { stopPlan } from '../actions.js';
import { isActive } from '../model.js';
import { actionControl } from './action-control.js';
import { el, elapsedEl, mono, muted, pillEl } from '../dom.js';
import { formatElapsed, formatTimestamp } from '../format.js';
import { projectPath, taskPath, viewPath } from '../routes.js';
import { runTabs } from './diff-head.js';
import { typeLabel } from '../workers-model.js';
import { runStatus, tokenLine, usedOfLimit, type RunStatus } from '../run-rows.js';
import type { RunState, State } from '../store.js';

const BAD_NOTICE = 'run-notice run-notice-bad';

export function launchOf(state: State, runId: string): Launch | undefined {
  return state.snapshot?.launches.find((launch) => launch.runId === runId);
}

interface Facts {
  readonly taskId: string | null;
  readonly worker: string | null;
}

function factsOf(state: State, runId: string, info: RunInfoData | null): Facts {
  const launch = launchOf(state, runId);
  return { taskId: info?.taskId ?? launch?.task ?? null, worker: info?.worker ?? launch?.worker ?? null };
}

function statusNodes(status: RunStatus): Node[] {
  if (status.kind === 'running') {
    const since = status.since;
    return since === null ? [pillEl(status.pill)] : [pillEl(status.pill), elapsedEl(since, formatElapsed(Date.now() - Date.parse(since)))];
  }
  if (status.kind === 'finished') {
    return status.durationMs === null ? [pillEl(status.pill)] : [pillEl(status.pill), mono(`after ${formatElapsed(status.durationMs)}`, 'muted')];
  }
  return [pillEl(status.pill), muted('The launcher ended without a result.')];
}

function fact(name: string, ...value: (Node | string)[]): HTMLDivElement {
  return el('div', { class: 'fact' }, el('dt', {}, name), el('dd', {}, ...value));
}

/** A label and a mono value; nothing when the run did not record the value. */
function labelled(name: string, value: string | null): Node | null {
  return value === null ? null : el('span', {}, `${name} `, mono(value));
}

function runnerText(info: RunInfoData | null): string | null {
  const runner = info?.runner ?? null;
  return runner === null ? null : typeLabel(runner);
}

function whoNodes(projectId: string, facts: Facts, info: RunInfoData | null): Node[] {
  const task = facts.taskId === null ? null : el('span', {}, 'Task ', el('a', { class: 'mono', href: taskPath(projectId, facts.taskId) }, facts.taskId));
  const started = info?.startedAt ?? null;
  return [task, labelled('Worker', facts.worker), labelled('Model', info?.model ?? null), labelled('Runner', runnerText(info)), labelled('Started', started === null ? null : formatTimestamp(started))].filter((node) => node !== null);
}

function factNodes(run: RunState): Node[] {
  const limits = run.info?.limits;
  const tokens = run.counts.tokens;
  const timeout = limits?.timeoutMs ?? null;
  const nodes = [
    fact('Tool calls', mono(usedOfLimit(run.counts.toolCalls, limits?.maxToolCalls ?? null))),
    fact('Check runs', mono(usedOfLimit(run.counts.checkRuns, limits?.maxCheckRuns ?? null))),
  ];
  if (tokens !== null) {
    nodes.push(fact('Tokens', mono(tokenLine(tokens))));
  }
  if (timeout !== null) {
    nodes.push(fact('Time limit', mono(formatElapsed(timeout))));
  }
  return nodes;
}

function backLink(projectId: string, taskId: string | null): Node {
  return taskId === null ? el('a', { class: 'back-link', href: viewPath(projectId, 'tasks') }, '← All tasks') : el('a', { class: 'back-link', href: taskPath(projectId, taskId) }, '← Task ', mono(taskId));
}

/** What the launcher itself reported when it failed, in its own words, with no guess at the cause. */
function launchProblem(launch: Launch | undefined): Node | null {
  if (launch?.state !== 'finished' || launch.errorCode === null) {
    return null;
  }
  const message = launch.errorMessage ?? 'The launcher gave no message.';
  const outcome = launch.outcome === null ? null : el('span', {}, ' Outcome ', mono(launch.outcome), '.');
  return el('p', { class: BAD_NOTICE, role: 'status' }, 'The launch ended with ', mono(launch.errorCode), `: ${message}`, outcome);
}

function stopControl(projectId: string, launch: Launch | undefined): Node | null {
  return launch !== undefined && isActive(launch) ? actionControl(projectId, stopPlan(launch)) : null;
}

export function headerNodes(state: State, run: RunState, projectId: string, runId: string): Node[] {
  const facts = factsOf(state, runId, run.info);
  const status = runStatus({ info: run.info, complete: run.complete, launchState: launchOf(state, runId)?.state ?? null });
  return [
    backLink(projectId, facts.taskId),
    runTabs(projectId, runId, 'events'),
    el('h1', { class: 'run-title' }, mono(runId, 'run-id'), el('span', { class: 'run-status' }, ...statusNodes(status))),
    el('p', { class: 'run-who' }, ...whoNodes(projectId, facts, run.info)),
    ...[launchProblem(launchOf(state, runId)), stopControl(projectId, launchOf(state, runId))].filter((node) => node !== null),
    el('dl', { class: 'facts' }, ...factNodes(run)),
  ];
}

export function noticeNodes(run: RunState, reconnect: () => void): Node[] {
  const nodes: Node[] = [];
  if (run.problem !== null) {
    nodes.push(el('div', { class: BAD_NOTICE, role: 'status' }, `The daemon could not read this run's events for a while: ${run.problem.message} `, mono(run.problem.code, 'muted'), ' It keeps trying.'));
  }
  if (run.stream === 'reconnecting' || run.stream === 'disconnected') {
    const button = el('button', { type: 'button', class: 'button small' }, 'Reconnect now');
    button.addEventListener('click', reconnect);
    const text = run.stream === 'disconnected' ? 'The stream of this run was lost.' : 'The stream of this run was interrupted; the browser is retrying.';
    nodes.push(el('div', { class: BAD_NOTICE, role: 'status' }, text, ' ', button));
  }
  return nodes;
}

function problemBox(title: string, text: string, code: string, projectId: string): Node {
  return el('div', { class: 'panel run-problem' }, el('h2', {}, title), el('p', {}, text, mono(code, 'muted')), el('p', {}, el('a', { href: projectPath(projectId) }, 'Back to the project')));
}

const KNOWN: Readonly<Record<string, { readonly title: string; readonly text: string }>> = {
  RUN_NOT_FOUND: { title: 'Run not found', text: 'This project has no such run. It may have been deleted, or the address is wrong. ' },
  RUN_OUTPUT_MISSING: { title: 'This run kept no output', text: 'The run folder has no stdout.jsonl, so there are no events to show. ' },
};

/** The designed error state of the run: not found, no retained output, or another failure. */
export function problemPanel(run: RunState, projectId: string): Node | null {
  const error = run.infoError?.code === 'RUN_NOT_FOUND' ? run.infoError : (run.streamError ?? run.infoError);
  if (error === null) {
    return null;
  }
  const known = Object.hasOwn(KNOWN, error.code) ? KNOWN[error.code] : undefined;
  return known === undefined ? problemBox('The events of this run cannot be read', `${error.message} `, error.code, projectId) : problemBox(known.title, known.text, error.code, projectId);
}
