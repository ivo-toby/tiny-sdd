import type { ActionData } from '../../src/api/contract.js';
import * as api from './api.js';
import { doneMessage, missingField, rememberOperator, rememberedOperator, type ActionPlan, type FieldName, type Values } from './actions.js';
import { lost } from './controller.js';
import type { Failure } from './api.js';
import { notify } from './store.js';

/** A form that is open, an action that is running, or the error of the last try; gone once the action went through. */
export interface ActionEntry {
  phase: 'closed' | 'confirm' | 'busy';
  values: Partial<Record<FieldName, string>>;
  /** What the CLI (or the daemon) said, with the CLI's code when it refused. */
  error: string | null;
}

export interface ActionNotice {
  readonly text: string;
  /** The CLI's own warnings of the command. */
  readonly warnings: readonly string[];
}

interface ActionStore {
  readonly entries: Map<string, ActionEntry>;
  notice: ActionNotice | null;
  /** Counts changes the views must redraw for; typing does not count. */
  version: number;
}

export const actionState: ActionStore = { entries: new Map(), notice: null, version: 0 };

/** What the CLI said, with its code; for a failure of the daemon, our message and code. */
function describe(error: Failure): string {
  return error.cli === undefined ? `${error.message} (${error.code})` : `${error.cli.message} (${error.cli.code})`;
}

function entryKey(projectId: string, plan: ActionPlan): string {
  return `${projectId}|${plan.key}`;
}

export function entryOf(projectId: string, plan: ActionPlan): ActionEntry | undefined {
  return actionState.entries.get(entryKey(projectId, plan));
}

function changed(): void {
  actionState.version += 1;
  notify();
}

/** Opens the form; the name field starts with the one remembered in this browser, never with a guess. */
export function openAction(projectId: string, plan: ActionPlan): void {
  const by = rememberedOperator();
  const worker = plan.workerChoice?.value ?? '';
  actionState.entries.set(entryKey(projectId, plan), { phase: 'confirm', values: { ...(by === '' ? {} : { by }), ...(plan.note === undefined ? {} : { reason: plan.note }), ...(worker === '' ? {} : { worker }) }, error: null });
  changed();
  if (plan.fields.includes('evidence') && plan.taskId !== null) {
    void prefillEvidence(projectId, plan, plan.taskId);
  }
}

/** Fills the review notes field with the newest review-loop report of the task, unless the operator already typed there. */
async function prefillEvidence(projectId: string, plan: ActionPlan, taskId: string): Promise<void> {
  const reply = await api.getFiles(projectId, '', taskId);
  const entry = actionState.entries.get(entryKey(projectId, plan));
  const report = reply.ok ? reply.data.latestReport : null;
  if (report !== null && entry?.phase === 'confirm' && (entry.values.evidence ?? '') === '') {
    entry.values.evidence = report;
    changed();
  }
}

export function cancelAction(projectId: string, plan: ActionPlan): void {
  actionState.entries.delete(entryKey(projectId, plan));
  changed();
}

/** Typing changes no view, so it does not redraw. */
export function setValue(projectId: string, plan: ActionPlan, field: FieldName, value: string): void {
  const key = entryKey(projectId, plan);
  const entry = actionState.entries.get(key) ?? { phase: 'closed' as const, values: {}, error: null };
  entry.values[field] = value;
  actionState.entries.set(key, entry);
}

export function dismissNotice(): void {
  actionState.notice = null;
  changed();
}

function succeeded(projectId: string, plan: ActionPlan, values: Values, data: ActionData): void {
  actionState.entries.delete(entryKey(projectId, plan));
  const by = values.by?.trim();
  if (by !== undefined && by !== '') {
    rememberOperator(by);
  }
  actionState.notice = { text: doneMessage(plan, by), warnings: data.warnings };
}

/** Sends the action once; while it runs the entry is busy so no second click goes out. */
export async function submitAction(projectId: string, plan: ActionPlan): Promise<void> {
  const key = entryKey(projectId, plan);
  const entry = actionState.entries.get(key) ?? { phase: 'closed' as const, values: {}, error: null };
  if (entry.phase === 'busy') {
    return;
  }
  const missing = missingField(plan, entry.values);
  if (missing !== null) {
    actionState.entries.set(key, { ...entry, error: missing });
    changed();
    return;
  }
  actionState.entries.set(key, { ...entry, phase: 'busy', error: null });
  changed();
  const reply = await api.postAction(projectId, plan.path, plan.body(entry.values));
  if (reply.ok) {
    succeeded(projectId, plan, entry.values, reply.data);
  } else if (!lost(reply.error)) {
    actionState.entries.set(key, { ...entry, phase: plan.confirm ? 'confirm' : 'closed', error: describe(reply.error) });
  }
  changed();
}
