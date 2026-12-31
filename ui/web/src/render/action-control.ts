import { actionState, cancelAction, dismissNotice, entryOf, openAction, setValue, submitAction, type ActionEntry } from '../action-state.js';
import { fieldLabel, VERDICTS, type ActionPlan, type FieldName } from '../actions.js';
import { el } from '../dom.js';
import { helpButton } from '../help.js';
import { attachSuggestions } from './suggest-list.js';
import { workerPickEl } from './worker-pick.js';

const WORKING = 'Working…';

function fieldHelp(field: FieldName): string | null {
  switch (field) {
    case 'by':
      return 'Recorded by TinySDD as the operator. It is a label, not a login.';
    case 'evidence':
      return 'A path inside the project, for example docs/reviews/task.md. Matching files are suggested while you type, and the newest review-loop report of this task is filled in when there is one; any other path can still be typed. TinySDD reads the file; the page does not.';
    case 'reason':
      return 'TinySDD stores one sentence with this decision, for whoever reads the history later. The text that is filled in is enough; change it when you have something to add.';
    case 'remark':
      return 'The worker reads this together with the brief. Say what to change, in your own words.';
    case 'verdict':
    case 'worker':
      return null;
  }
}

function input(projectId: string, plan: ActionPlan, entry: ActionEntry, field: FieldName): HTMLElement {
  const value = entry.values[field] ?? '';
  const control =
    field === 'verdict'
      ? el('select', { name: field, 'data-key': `${plan.key}:${field}` }, el('option', { value: '' }, 'Choose…'), ...VERDICTS.map((verdict) => el('option', { value: verdict }, verdict)))
      : el('input', { name: field, type: 'text', autocomplete: 'off', spellcheck: 'false', value, 'data-key': `${plan.key}:${field}` });
  if (control instanceof HTMLSelectElement) {
    control.value = value;
  }
  control.disabled = entry.phase === 'busy';
  control.addEventListener('input', () => {
    setValue(projectId, plan, field, control.value);
  });
  const help = fieldHelp(field);
  const labelled = el('label', { class: 'action-field' }, el('span', { class: 'field-label' }, fieldLabel(field)), control, help === null ? null : el('span', { class: 'muted help' }, help));
  if (field !== 'evidence' || !(control instanceof HTMLInputElement)) {
    return labelled;
  }
  const choices = attachSuggestions({
    projectId,
    taskId: plan.taskId,
    id: `suggest-${plan.kind}`,
    control,
    onChoose: (path) => {
      setValue(projectId, plan, field, path);
    },
  });
  return el('div', { class: 'action-evidence' }, labelled, ...choices);
}

function errorLine(entry: ActionEntry | undefined): HTMLElement {
  return el('p', { class: 'action-error', role: 'alert' }, entry?.error ?? '');
}

function runButton(projectId: string, plan: ActionPlan, entry: ActionEntry | undefined): HTMLButtonElement {
  const busy = entry?.phase === 'busy';
  const button = el('button', { type: 'button', class: 'button action-button', ...(busy ? { 'aria-busy': 'true' } : {}) }, busy ? WORKING : plan.label);
  button.disabled = busy;
  button.addEventListener('click', () => {
    if (plan.confirm) {
      openAction(projectId, plan);
    } else {
      void submitAction(projectId, plan);
    }
  });
  return button;
}

function confirmForm(projectId: string, plan: ActionPlan, entry: ActionEntry): HTMLFormElement {
  const busy = entry.phase === 'busy';
  const submit = el('button', { type: 'submit', class: 'button primary', ...(busy ? { 'aria-busy': 'true' } : {}) }, busy ? WORKING : plan.confirmLabel);
  submit.disabled = busy;
  const cancel = el('button', { type: 'button', class: 'button' }, 'Cancel');
  cancel.disabled = busy;
  cancel.addEventListener('click', () => {
    cancelAction(projectId, plan);
  });
  const worker = workerPickEl(plan, entry.values.worker ?? plan.workerChoice?.value ?? '', `${plan.key}:worker`, (value) => {
    setValue(projectId, plan, 'worker', value);
  });
  const form = el(
    'form',
    { class: 'action-form', 'aria-label': plan.confirmLabel },
    el('p', { class: 'action-binds-title' }, 'This will: ', helpButton(plan.kind)),
    el('ul', { class: 'action-binds' }, ...plan.binds.map((line) => el('li', {}, line))),
    ...plan.fields.map((field) => input(projectId, plan, entry, field)),
    worker,
    errorLine(entry),
    el('div', { class: 'action-buttons' }, submit, cancel),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitAction(projectId, plan);
  });
  return form;
}

/** The button of an action, which opens its confirmation form; an action without a form runs at the click. */
export function actionControl(projectId: string, plan: ActionPlan): HTMLElement {
  const entry = entryOf(projectId, plan);
  const open = entry !== undefined && entry.phase !== 'closed';
  const worker = workerPickEl(plan, entry?.values.worker ?? plan.workerChoice?.value ?? '', `${plan.key}:worker`, (value) => {
    setValue(projectId, plan, 'worker', value);
  });
  return el('div', { class: 'action', 'data-action': plan.kind }, open ? confirmForm(projectId, plan, entry) : el('div', { class: 'action-row' }, runButton(projectId, plan, entry), worker, helpButton(plan.kind), errorLine(entry)));
}

/** The notice whose technical notes the operator opened; a redraw of the page keeps them open. */
let opened: unknown = null;

/** The CLI's warnings, closed until asked for: they are about the worker's set-up, not about what to do next. */
function technicalNotes(notice: { readonly warnings: readonly string[] }): HTMLElement | null {
  const count = notice.warnings.length;
  if (count === 0) {
    return null;
  }
  const details = el('details', { class: 'action-warnings' }, el('summary', {}, count === 1 ? '1 technical note' : `${String(count)} technical notes`), el('ul', {}, ...notice.warnings.map((warning) => el('li', {}, warning))));
  details.open = opened === notice;
  details.addEventListener('toggle', () => {
    opened = details.open ? notice : null;
  });
  return details;
}

/** What the last action did, until the operator dismisses it; the CLI's warnings are behind "technical notes". */
export function noticeNodes(): Node[] {
  const { notice } = actionState;
  if (notice === null) {
    return [];
  }
  const dismiss = el('button', { type: 'button', class: 'button small ghost' }, 'Dismiss');
  dismiss.addEventListener('click', dismissNotice);
  return [el('div', { class: 'action-notice', role: 'status' }, el('p', {}, notice.text, ' ', dismiss), technicalNotes(notice))];
}
