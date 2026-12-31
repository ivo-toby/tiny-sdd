import { fieldLabel, missingField, type ActionPlan, type FieldName } from '../actions.js';
import type { ButtonSpec, CardSpec, IdentitySpec } from '../card-spec.js';
import { entryOf, runCard, setCardValue, setEditing, setPanel, setParked, valuesOf, type PartialCode } from '../card-state.js';
import { el } from '../dom.js';
import { attachSuggestions } from './suggest-list.js';
import { runPlanOf } from './card-run.js';
import { workerPickEl as workerSelect } from './worker-pick.js';

/** After a failure between the two steps the main button says what it does now: the second step only. */
const RETRY_LABELS: Readonly<Record<PartialCode, string>> = {
  APPROVED_NOT_STARTED: 'Try starting the worker again',
  SENT_BACK_NOT_STARTED: 'Try starting the worker again',
  APPLIED_NOT_ACCEPTED: 'Try recording my OK again',
};

function planButtonEl(projectId: string, cardKey: string, button: Extract<ButtonSpec, { type: 'plan' }>): HTMLElement {
  const half = button.primary ? entryOf(projectId, cardKey)?.partial : null;
  const label = half === null || half === undefined ? button.label : RETRY_LABELS[half.code];
  return runPlanOf({ projectId, cardKey }, button.plan, button.primary ? 'primary' : 'plain', label);
}

function panelButtonEl(projectId: string, cardKey: string, spec: CardSpec, button: Extract<ButtonSpec, { type: 'panel' }>): HTMLElement {
  const open = entryOf(projectId, cardKey)?.panel === 'send-back';
  const toggle = el('button', { type: 'button', class: button.primary ? 'button turn-button action-button' : 'button', 'aria-expanded': String(open), 'data-key': `${cardKey}:panel` }, button.label);
  toggle.addEventListener('click', () => {
    setPanel(projectId, cardKey, spec.taskId, open ? 'none' : 'send-back');
  });
  return toggle;
}

function parkButtonEl(projectId: string, spec: CardSpec, button: Extract<ButtonSpec, { type: 'park' }>): HTMLElement {
  const park = el('button', { type: 'button', class: 'button ghost' }, button.label);
  park.addEventListener('click', () => {
    if (spec.taskId !== null) {
      setParked(projectId, spec.taskId, true);
    }
  });
  return park;
}

function buttonEl(projectId: string, cardKey: string, spec: CardSpec, button: ButtonSpec): HTMLElement {
  switch (button.type) {
    case 'plan':
      return planButtonEl(projectId, cardKey, button);
    case 'link':
      return el('a', { class: 'button', href: button.href }, button.label);
    case 'panel':
      return panelButtonEl(projectId, cardKey, spec, button);
    case 'park':
      return parkButtonEl(projectId, spec, button);
  }
}

/** The buttons of a card: the first one is what the card is about, the others are the smaller choices. */
export function buttonsEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement {
  return el('div', { class: 'card-buttons' }, ...spec.buttons.map((button) => buttonEl(projectId, cardKey, spec, button)));
}

/** The worker picker of the card's first plan that starts a worker (Go or Start). */
export function workerPickEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement | null {
  const plan = spec.buttons.find((button): button is Extract<ButtonSpec, { type: 'plan' }> => button.type === 'plan' && button.plan.workerChoice !== undefined)?.plan;
  if (plan === undefined) {
    return null;
  }
  const value = valuesOf(projectId, cardKey, plan).worker ?? '';
  return workerSelect(plan, value, `${cardKey}:worker`, (next) => {
    setCardValue({ projectId, cardKey, taskId: spec.taskId }, 'worker', next);
  });
}

interface FieldTarget {
  readonly projectId: string;
  readonly cardKey: string;
  readonly spec: CardSpec;
  readonly plan: ActionPlan;
}

function fieldEl(target: FieldTarget, field: FieldName): HTMLElement {
  const { projectId, cardKey, spec, plan } = target;
  const card = { projectId, cardKey, taskId: spec.taskId };
  const value = valuesOf(projectId, cardKey, plan)[field] ?? '';
  const control = el('input', { name: field, type: 'text', autocomplete: 'off', spellcheck: 'false', value, 'data-key': `${cardKey}:${field}` });
  control.addEventListener('input', () => {
    setCardValue(card, field, control.value);
  });
  const labelled = el('label', { class: 'action-field' }, el('span', { class: 'field-label' }, fieldLabel(field)), control);
  if (field !== 'evidence') {
    return labelled;
  }
  const choices = attachSuggestions({ projectId, taskId: spec.taskId, id: `suggest-${cardKey}`, control, onChoose: (path) => {
      setCardValue(card, 'evidence', path);
    },
  });
  return el('div', { class: 'action-evidence' }, labelled, ...choices);
}

function shownFields(identity: IdentitySpec): FieldName[] {
  return identity.plan.fields.filter((field) => field !== 'remark' && (field !== 'reason' || identity.note !== null));
}

/** The fields the operator is asked for: shown while a value is missing (the name, once; a notes file when no report exists) or after "change". */
function fieldsEl(projectId: string, cardKey: string, spec: CardSpec, identity: IdentitySpec): HTMLElement {
  const form = el('div', { class: 'identity-fields', role: 'group', 'aria-label': 'Who is recorded, and what' }, ...shownFields(identity).map((field) => fieldEl({ projectId, cardKey, spec, plan: identity.plan }, field)));
  form.addEventListener('keydown', (event) => {
    // Choosing a suggestion with Enter is not a request to run the plan: the list has already taken the key.
    if (event.key === 'Enter' && !event.defaultPrevented && event.target instanceof HTMLInputElement && !event.isComposing) {
      event.preventDefault();
      void runCard(projectId, cardKey, identity.plan);
    }
  });
  return form;
}

function summaryText(identity: IdentitySpec, by: string, evidence: string): string {
  const shown = `evidence ${identity.evidence ?? evidence}`;
  const what = identity.note === null ? shown : `note “${identity.note}”`;
  return `as ${by} · ${what} · `;
}

/** "as ivo · note “…” · change": what will be recorded, with the way to change it; the fields themselves when a value is missing. */
export function identityEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement | null {
  const { identity } = spec;
  if (identity === null) {
    return null;
  }
  const values = valuesOf(projectId, cardKey, identity.plan);
  const editing = entryOf(projectId, cardKey)?.editing === true || missingField(identity.plan, values) !== null;
  if (editing) {
    const done = missingField(identity.plan, values) === null ? el('button', { type: 'button', class: 'link-button', 'data-key': `${cardKey}:done` }, 'Done') : null;
    done?.addEventListener('click', () => {
      setEditing(projectId, cardKey, spec.taskId, false);
    });
    return el('div', { class: 'identity identity-open' }, fieldsEl(projectId, cardKey, spec, identity), el('p', { class: 'muted small-note' }, 'Your name is kept in this browser only. TinySDD records it as a label.'), done);
  }
  const change = el('button', { type: 'button', class: 'link-button', 'data-key': `${cardKey}:change` }, 'change');
  change.addEventListener('click', () => {
    setEditing(projectId, cardKey, spec.taskId, true);
  });
  return el('p', { class: 'identity mono' }, summaryText(identity, values.by ?? '', values.evidence ?? 'none yet'), change);
}
