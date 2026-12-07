import { fieldLabel, missingField, type ActionPlan, type FieldName } from '../actions.js';
import type { ButtonSpec, CardSpec, IdentitySpec } from '../card-spec.js';
import { entryOf, runCard, setCardValue, setEditing, setPanel, setParked, valuesOf, type PartialCode } from '../card-state.js';
import { el } from '../dom.js';
import { attachSuggestions } from './suggest-list.js';
import { runPlanOf } from './card-run.js';

/** After a failure between the two steps the main button says what it does now: the second step only. */
const RETRY_LABELS: Readonly<Record<PartialCode, string>> = {
  APPROVED_NOT_STARTED: 'Try starting the worker again',
  SENT_BACK_NOT_STARTED: 'Try starting the worker again',
  APPLIED_NOT_ACCEPTED: 'Try recording my OK again',
};

function buttonEl(projectId: string, cardKey: string, spec: CardSpec, button: ButtonSpec): HTMLElement {
  switch (button.type) {
    case 'plan': {
      const half = button.primary ? entryOf(projectId, cardKey)?.partial : null;
      return runPlanOf(projectId, cardKey, button.plan, button.primary ? 'primary' : 'plain', half === null || half === undefined ? button.label : RETRY_LABELS[half.code]);
    }
    case 'link':
      return el('a', { class: 'button', href: button.href }, button.label);
    case 'panel': {
      const open = entryOf(projectId, cardKey)?.panel === 'send-back';
      const toggle = el('button', { type: 'button', class: button.primary ? 'button turn-button action-button' : 'button', 'aria-expanded': String(open), 'data-key': `${cardKey}:panel` }, button.label);
      toggle.addEventListener('click', () => {
        setPanel(projectId, cardKey, spec.taskId, open ? 'none' : 'send-back');
      });
      return toggle;
    }
    case 'park': {
      const park = el('button', { type: 'button', class: 'button ghost' }, button.label);
      park.addEventListener('click', () => {
        if (spec.taskId !== null) {
          setParked(projectId, spec.taskId, true);
        }
      });
      return park;
    }
  }
}

/** The buttons of a card: the first one is what the card is about, the others are the smaller choices. */
export function buttonsEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement {
  return el('div', { class: 'card-buttons' }, ...spec.buttons.map((button) => buttonEl(projectId, cardKey, spec, button)));
}

function fieldEl(projectId: string, cardKey: string, spec: CardSpec, plan: ActionPlan, field: FieldName): HTMLElement {
  const value = valuesOf(projectId, cardKey, plan)[field] ?? '';
  const control = el('input', { name: field, type: 'text', autocomplete: 'off', spellcheck: 'false', value, 'data-key': `${cardKey}:${field}` });
  control.addEventListener('input', () => {
    setCardValue(projectId, cardKey, spec.taskId, field, control.value);
  });
  const labelled = el('label', { class: 'action-field' }, el('span', { class: 'field-label' }, fieldLabel(field)), control);
  if (field !== 'evidence') {
    return labelled;
  }
  const choices = attachSuggestions({ projectId, taskId: spec.taskId, id: `suggest-${cardKey}`, control, onChoose: (path) => setCardValue(projectId, cardKey, spec.taskId, 'evidence', path) });
  return el('div', { class: 'action-evidence' }, labelled, ...choices);
}

function shownFields(identity: IdentitySpec): FieldName[] {
  return identity.plan.fields.filter((field) => field !== 'remark' && (field !== 'reason' || identity.note !== null));
}

/** The fields the operator is asked for: shown while a value is missing (the name, once; a notes file when no report exists) or after "change". */
function fieldsEl(projectId: string, cardKey: string, spec: CardSpec, identity: IdentitySpec): HTMLElement {
  const form = el('div', { class: 'identity-fields', role: 'group', 'aria-label': 'Who is recorded, and what' }, ...shownFields(identity).map((field) => fieldEl(projectId, cardKey, spec, identity.plan, field)));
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
  const what = identity.note === null ? (identity.evidence === null ? `evidence ${evidence}` : `evidence ${identity.evidence}`) : `note “${identity.note}”`;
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
