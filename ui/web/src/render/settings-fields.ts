// What the settings controls share: the form's input and context, the box around a field (label, hints, error) and small helpers.
import type { PiModelsData } from '../../../src/api/contract.js';
import type { ProjectSettingsData, SettingsData } from '../../../src/api/settings-contract.js';
import { el } from '../dom.js';
import { defaultFor, fieldDef, onOff, type Draft, type FieldDef, type Patch, type Scope } from '../settings-model.js';

export interface FormInput {
  readonly scope: Scope;
  readonly global: SettingsData;
  readonly project: ProjectSettingsData | null;
  /** The saved values; the patch holds the difference from these. */
  readonly saved: Draft;
  /** What the controls start with: the saved values, or an unsaved draft that is carried over. */
  readonly initial: Draft;
  readonly pi: PiModelsData | null;
  /** A group that applies at once (the MCP servers), placed after the roles and outside the Save form. */
  readonly liveGroup?: HTMLElement;
  /** Runs after every edit, so the view can tell whether anything is unsaved. */
  readonly onEdit: (dirty: boolean) => void;
  readonly onSave: (patch: Patch) => Promise<void>;
  readonly onDiscard: () => void;
}

export interface Control {
  get(): string;
  set(value: string): void;
  focus(): void;
}

export interface Box {
  readonly node: HTMLElement;
  showError(message: string | null): void;
}

/** The controls of one form, found by field id, and what to call after an edit. */
export interface Context {
  readonly input: FormInput;
  readonly controls: Map<string, Control>;
  readonly boxes: Map<string, Box>;
  readonly edited: () => void;
}

export const ERROR_CLASS = 'field-error';
export const HINT_CLASS = 'hint';
export const NO_VALUE = 'not set';

export function domId(scope: Scope, id: string): string {
  return `settings-${scope}-${id.replaceAll('.', '-')}`;
}

export function aField(id: string): FieldDef {
  const field = fieldDef(id);
  if (field === undefined) {
    throw new Error(`no settings field ${id}`);
  }
  return field;
}

export function startOf(ctx: Context, id: string): string {
  return ctx.input.initial[id] ?? '';
}

/** What a project follows for this field; null in the global scope, which follows nothing. */
export function defaultText(field: FieldDef, input: FormInput): string | null {
  if (input.scope !== 'project') {
    return null;
  }
  const value = defaultFor(field.id, input.global);
  return field.kind === 'bool' ? onOff(value) : value;
}

export function followsText(field: FieldDef, input: FormInput): string {
  return `follows default: ${defaultText(field, input) ?? NO_VALUE}`;
}

/** The line that tells a project whether a field follows the default or has its own value. */
export function followsLine(field: FieldDef, input: FormInput, empty: boolean): string {
  return empty ? followsText(field, input) : `default: ${defaultText(field, input) ?? NO_VALUE}`;
}

/**
 * What a project shows for one field: whether the value is its own or the inherited default, what the default is, and a
 * button that goes back to it. In the global scope there is nothing to inherit, so every part is empty.
 */
export interface Origin {
  readonly badge: Node | null;
  readonly hints: readonly Node[];
  /** The caller adds the click listener: only it knows how to empty its control. */
  readonly reset: HTMLButtonElement;
  refresh(empty: boolean): void;
}

/** `own` shows the default's line only while the field has its own value: an empty field already shows the default itself. */
export function originOf(field: FieldDef, input: FormInput, lines: 'always' | 'own' | 'none' = 'own'): Origin {
  const reset = el('button', { type: 'button', class: 'button small ghost' }, 'Use default');
  if (input.scope !== 'project') {
    return { badge: null, hints: [], reset, refresh: () => undefined };
  }
  const badge = el('span', { class: 'origin-badge mono' });
  const line = el('p', { class: HINT_CLASS });
  return {
    badge,
    hints: lines === 'none' ? [] : [line, reset],
    reset,
    refresh(empty) {
      badge.textContent = empty ? 'default' : 'own value';
      badge.setAttribute('data-own', String(!empty));
      line.textContent = followsLine(field, input, empty);
      reset.hidden = empty;
      line.hidden = empty && lines === 'own';
    },
  };
}

export function emptyOption(field: FieldDef, input: FormInput): HTMLOptionElement {
  return el('option', { value: '' }, input.scope === 'project' ? followsText(field, input) : NO_VALUE);
}

export function restartBadge(field: FieldDef, input: FormInput): Node | null {
  return input.scope === 'global' && input.global.apply[field.id] === 'restart' ? el('span', { class: 'restart-badge mono' }, 'restart to apply') : null;
}

/** An option list in which the current value stays selectable even when the list does not name it. */
export function withCurrent(options: HTMLOptionElement[], value: string): HTMLOptionElement[] {
  return value !== '' && !options.some((option) => option.value === value) ? [...options, el('option', { value }, value)] : options;
}

export function selectOf(id: string, options: HTMLOptionElement[], value: string): HTMLSelectElement {
  const select = el('select', { id }, ...withCurrent(options, value));
  select.value = value;
  return select;
}

export interface BoxSpec {
  readonly id: string;
  readonly label: string;
  readonly control: HTMLElement;
  readonly extras?: readonly (Node | null)[];
  readonly hints?: readonly (Node | null)[];
}

/** A field: its label, the control, its hints, and a line for a refusal that names it. */
export function fieldBox(spec: BoxSpec): Box {
  const { id, control } = spec;
  const error = el('p', { class: ERROR_CLASS, id: `${id}-error`, hidden: '' });
  const label = el('label', { for: id, class: 'sfield-label' }, spec.label, ...(spec.extras ?? []));
  const node = el('div', { class: 'sfield' }, label, control, el('div', { class: 'hints' }, ...(spec.hints ?? [])), error);
  return {
    node,
    showError(message) {
      error.hidden = message === null;
      error.textContent = message ?? '';
      if (message === null) {
        control.removeAttribute('aria-invalid');
        control.removeAttribute('aria-describedby');
      } else {
        control.setAttribute('aria-invalid', 'true');
        control.setAttribute('aria-describedby', error.id);
      }
    },
  };
}

/** Keeps a control and its box under the field id; returns the box's node. */
export function register(ctx: Context, id: string, control: Control, made: Box): Node {
  ctx.controls.set(id, control);
  ctx.boxes.set(id, made);
  return made.node;
}

export interface GroupHead {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  /** True for a group whose changes apply when the operator acts, with no Save. */
  readonly live?: boolean;
  /** True for a group that needs a restart of the daemon. */
  readonly restart?: boolean;
}

/** The top of a settings group: its title, one line on what it is for, and how its changes apply. */
export function groupHead(spec: GroupHead): HTMLElement {
  const badge = spec.live === true ? el('span', { class: 'live-badge mono' }, 'applies at once') : null;
  const restart = spec.restart === true ? el('span', { class: 'restart-badge mono' }, 'restart to apply') : null;
  return el('div', { class: 'settings-group-head' }, el('div', { class: 'settings-group-line' }, el('h2', { class: 'settings-group-title', id: spec.id }, spec.title), badge, restart), el('p', { class: HINT_CLASS }, spec.about));
}
