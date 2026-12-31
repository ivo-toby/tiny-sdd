import type { ActionData } from '../../src/api/contract.js';
import * as api from './api.js';
import { actionState } from './action-state.js';
import { doneMessage, missingField, rememberOperator, rememberedOperator, type ActionPlan, type FieldName, type Values } from './actions.js';
import { lost } from './controller.js';
import type { Failure } from './api.js';
import { activeLaunchOf, type ProjectView } from './model.js';
import { notify } from './store.js';

/** Where a card lives: its project, its key and the task it belongs to, if any. */
export interface CardAddress {
  readonly projectId: string;
  readonly cardKey: string;
  readonly taskId: string | null;
}

/** Failures that come after a first step went through: the card says so and offers the second step again. */
export type PartialCode = 'APPROVED_NOT_STARTED' | 'APPLIED_NOT_ACCEPTED' | 'SENT_BACK_NOT_STARTED';

export interface HalfDone {
  readonly code: PartialCode;
  /** One plain sentence: what went through and why the rest did not. */
  readonly text: string;
  /** The CLI's own code, shown after the sentence. */
  readonly cliCode: string | null;
}

/** What one card of the inbox holds between redraws: which fields are open, what was typed, what is running, what failed. */
export interface CardEntry {
  taskId: string | null;
  editing: boolean;
  panel: 'none' | 'send-back';
  values: Partial<Record<FieldName, string>>;
  /** The key of the plan that is running. */
  busy: string | null;
  error: string | null;
  partial: HalfDone | null;
}

const PARKED_KEY = 'tiny-sdd-ui.parked';

interface CardStore {
  readonly entries: Map<string, CardEntry>;
  parked: Set<string>;
}

export const cards: CardStore = { entries: new Map(), parked: new Set() };

function entryKey(projectId: string, cardKey: string): string {
  return `${projectId}|${cardKey}`;
}

function changed(): void {
  actionState.version += 1;
  notify();
}

export function entryOf(projectId: string, cardKey: string): CardEntry | undefined {
  return cards.entries.get(entryKey(projectId, cardKey));
}

function ensure(projectId: string, cardKey: string, taskId: string | null): CardEntry {
  const key = entryKey(projectId, cardKey);
  const found = cards.entries.get(key);
  if (found !== undefined) {
    return found;
  }
  const made: CardEntry = { taskId, editing: false, panel: 'none', values: {}, busy: null, error: null, partial: null };
  cards.entries.set(key, made);
  return made;
}

/** What the plan sends: the typed value, else the remembered name and the plan's own note. Nothing is invented. */
function withDefaults(typed: Values, plan: ActionPlan): Values {
  const defaults: { by?: string; reason?: string; worker?: string } = {};
  const by = typed.by ?? rememberedOperator();
  const reason = typed.reason ?? plan.note ?? '';
  const worker = typed.worker ?? plan.workerChoice?.value ?? '';
  if (by !== '') {
    defaults.by = by;
  }
  if (reason !== '') {
    defaults.reason = reason;
  }
  if (worker !== '') {
    defaults.worker = worker;
  }
  return { ...typed, ...defaults };
}

export function valuesOf(projectId: string, cardKey: string, plan: ActionPlan): Values {
  return withDefaults(entryOf(projectId, cardKey)?.values ?? {}, plan);
}

/** True when the plan can run now without asking for more. */
export function ready(projectId: string, cardKey: string, plan: ActionPlan): boolean {
  return missingField(plan, valuesOf(projectId, cardKey, plan)) === null;
}

/** Typing changes no view, so it does not redraw. */
export function setCardValue(card: CardAddress, field: FieldName, value: string): void {
  ensure(card.projectId, card.cardKey, card.taskId).values[field] = value;
}

export function setEditing(projectId: string, cardKey: string, taskId: string | null, editing: boolean): void {
  ensure(projectId, cardKey, taskId).editing = editing;
  changed();
}

export function setPanel(projectId: string, cardKey: string, taskId: string | null, panel: CardEntry['panel']): void {
  const entry = ensure(projectId, cardKey, taskId);
  entry.panel = panel;
  entry.error = null;
  changed();
}

function describe(error: Failure): string {
  return error.cli === undefined ? `${error.message} (${error.code})` : `${error.cli.message} (${error.cli.code})`;
}

function partialOf(error: Failure): HalfDone | null {
  const { code } = error;
  if (code !== 'APPROVED_NOT_STARTED' && code !== 'APPLIED_NOT_ACCEPTED' && code !== 'SENT_BACK_NOT_STARTED') {
    return null;
  }
  return { code, text: error.message, cliCode: error.cli?.code ?? null };
}

function succeeded(card: Pick<CardAddress, 'projectId' | 'cardKey'>, plan: ActionPlan, reply: { readonly values: Values; readonly data: ActionData }): void {
  const { values, data } = reply;
  const entry = ensure(card.projectId, card.cardKey, plan.taskId);
  Object.assign(entry, { busy: null, error: null, partial: null, panel: 'none', editing: false });
  entry.values = Object.fromEntries(Object.entries(entry.values).filter(([field]) => field === 'by' || field === 'reason'));
  const by = values.by?.trim();
  if (by !== undefined && by !== '') {
    rememberOperator(by);
  }
  actionState.notice = { text: doneMessage(plan, by, data.steps), warnings: data.warnings };
}

/**
 * Runs the plan of a card at the click. A missing required value opens the fields instead of sending anything.
 * While it runs the card is busy, so a second click sends nothing.
 */
export async function runCard(projectId: string, cardKey: string, plan: ActionPlan): Promise<void> {
  const entry = ensure(projectId, cardKey, plan.taskId);
  if (entry.busy !== null) {
    return;
  }
  const values = valuesOf(projectId, cardKey, plan);
  const missing = missingField(plan, values);
  if (missing !== null) {
    Object.assign(entry, { editing: true, error: missing });
    changed();
    return;
  }
  Object.assign(entry, { busy: plan.key, error: null });
  changed();
  const reply = await api.postAction(projectId, plan.path, plan.body(values));
  if (reply.ok) {
    succeeded({ projectId, cardKey }, plan, { values, data: reply.data });
  } else if (lost(reply.error)) {
    entry.busy = null;
  } else {
    const partial = partialOf(reply.error);
    Object.assign(entry, { busy: null, error: partial === null ? describe(reply.error) : null, partial: partial ?? entry.partial });
    if (partial !== null) {
      entry.panel = 'none';
    }
  }
  changed();
}

/** The tasks whose start must stay in the list: their go went through and their worker did not start. */
export function forcedStarts(projectId: string): Set<string> {
  const found = new Set<string>();
  for (const [key, entry] of cards.entries) {
    const code = entry.partial?.code;
    if (key.startsWith(`${projectId}|`) && entry.taskId !== null && (code === 'APPROVED_NOT_STARTED' || code === 'SENT_BACK_NOT_STARTED')) {
      found.add(entry.taskId);
    }
  }
  return found;
}

/** Forgets a failure the project has moved past: the worker runs now, or the task is accepted. */
export function pruneCards(projectId: string, view: ProjectView): void {
  for (const [key, entry] of cards.entries) {
    const task = entry.taskId === null ? undefined : view.tasks.find((item) => item.id === entry.taskId);
    const past = task === undefined || task.status === 'accepted' || (entry.taskId !== null && activeLaunchOf(view, entry.taskId) !== undefined);
    if (key.startsWith(`${projectId}|`) && entry.partial !== null && past) {
      entry.partial = null;
    }
  }
}

function readParked(): Set<string> {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(PARKED_KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeParked(): void {
  try {
    window.localStorage.setItem(PARKED_KEY, JSON.stringify([...cards.parked]));
  } catch {
    // Parking is a convenience of this browser; without storage the card simply stays where it is.
  }
}

cards.parked = readParked();

export function isParked(projectId: string, taskId: string): boolean {
  return cards.parked.has(entryKey(projectId, taskId));
}

/** "Not yet": this browser stops showing the card at full size; nothing is recorded in the project. */
export function setParked(projectId: string, taskId: string, parked: boolean): void {
  const key = entryKey(projectId, taskId);
  if (parked) {
    cards.parked.add(key);
  } else {
    cards.parked.delete(key);
  }
  writeParked();
  changed();
}
