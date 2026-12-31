import { fieldLabel, type ActionPlan } from '../actions.js';
import type { CardSpec } from '../card-spec.js';
import { entryOf, runCard, setCardValue, setPanel, valuesOf } from '../card-state.js';
import { commandBlock, el } from '../dom.js';
import { workerPickEl } from './worker-pick.js';
import { taskPath } from '../routes.js';

/** Details the operator opened stay open when the card is drawn again. */
const openDetails = new Set<string>();

/** Files, manifests, protected paths and the exact command, folded away; it remembers whether it is open. */
export function detailsEl(projectId: string, spec: CardSpec): HTMLDetailsElement {
  const key = spec.taskId ?? spec.key;
  const details = el(
    'details',
    { class: 'tech', 'data-key': `${spec.anchor}:details`, ...(openDetails.has(key) ? { open: '' } : {}) },
    el('summary', { class: 'mono' }, 'technical details: files, checks, protected paths, the tinysdd command'),
    el('dl', { class: 'tech-list' }, ...spec.details.flatMap((row) => [el('dt', {}, row.term), el('dd', { class: 'mono' }, row.value)])),
    commandBlock(spec.command, spec.heading),
    spec.taskId === null ? null : el('p', {}, el('a', { class: 'mono small-link', href: taskPath(projectId, spec.taskId) }, 'open the task')),
  );
  details.addEventListener('toggle', () => {
    if (details.open) {
      openDetails.add(key);
    } else {
      openDetails.delete(key);
    }
  });
  return details;
}

function sendBackWorker(projectId: string, cardKey: string, spec: CardSpec, plan: ActionPlan): HTMLElement | null {
  const value = valuesOf(projectId, cardKey, plan).worker ?? '';
  return workerPickEl(plan, value, `${cardKey}:send-back-worker`, (next) => {
    setCardValue({ projectId, cardKey, taskId: spec.taskId }, 'worker', next);
  });
}

/** "Send it back with a remark": the remark, who sends it, and what happens to it. */
export function sendBackEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement | null {
  const plan = spec.sendBack;
  const entry = entryOf(projectId, cardKey);
  if (plan === null || entry?.panel !== 'send-back') {
    return null;
  }
  const values = valuesOf(projectId, cardKey, plan);
  const remark = el('textarea', { name: 'remark', rows: '4', 'data-key': `${cardKey}:remark` });
  remark.value = values.remark ?? '';
  remark.addEventListener('input', () => {
    setCardValue({ projectId, cardKey, taskId: spec.taskId }, 'remark', remark.value);
  });
  const busy = entry.busy === plan.key;
  const send = el('button', { type: 'submit', class: 'button turn-button action-button', ...(busy ? { 'aria-busy': 'true' } : {}) }, busy ? 'Working…' : 'Send it back and start the worker');
  const cancel = el('button', { type: 'button', class: 'button' }, 'Cancel');
  send.disabled = entry.busy !== null;
  cancel.addEventListener('click', () => {
    setPanel(projectId, cardKey, spec.taskId, 'none');
  });
  const worker = sendBackWorker(projectId, cardKey, spec, plan);
  const form = el(
    'form',
    { class: 'send-back', 'aria-label': 'Send it back with a remark' },
    el('label', { class: 'action-field' }, el('span', { class: 'field-label' }, fieldLabel('remark')), remark),
    worker,
    el('p', { class: 'action-error', role: 'alert' }, entry.error ?? ''),
    el('p', { class: 'muted small-note' }, 'The worker reads this together with the brief. It is saved as a file under docs/reviews/ in your project, and your name goes with it. Then the worker builds the part again on top of what it built.'),
    el('div', { class: 'card-buttons' }, send, cancel),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void runCard(projectId, cardKey, plan);
  });
  return form;
}
