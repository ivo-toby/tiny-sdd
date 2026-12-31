import type { CardSpec } from '../card-spec.js';
import { entryOf, isParked, setParked } from '../card-state.js';
import { el } from '../dom.js';
import { buttonsEl, identityEl, workerPickEl } from './card-controls.js';
import { detailsEl, sendBackEl } from './card-extras.js';
import { factsEl, sectionEl } from './card-sections.js';
import { stepsEl } from './steps.js';

function problemEl(sentence: string, code: string | null, label: string): HTMLElement {
  return el('p', { class: 'card-problem', 'data-problem': label }, sentence, ...(code === null ? [] : [' ', el('code', { class: 'mono' }, code)]));
}

/** The line of the failure between the two CLI steps of a combined button, or a plain failure of the last try. */
function failureEl(projectId: string, cardKey: string): HTMLElement | null {
  const entry = entryOf(projectId, cardKey);
  if (entry?.partial !== null && entry?.partial !== undefined) {
    return el('p', { class: 'card-problem card-partial', role: 'alert', 'data-problem': 'partial' }, entry.partial.text, ...(entry.partial.cliCode === null ? [] : [' ', el('code', { class: 'mono' }, `(${entry.partial.cliCode})`)]));
  }
  // The send-back form shows its own error beside the field it is about.
  return el('p', { class: 'action-error', role: 'alert' }, entry?.panel === 'send-back' ? '' : (entry?.error ?? ''));
}

function parkedEl(projectId: string, spec: CardSpec): HTMLLIElement {
  const back = el('button', { type: 'button', class: 'button small' }, 'Bring back');
  back.addEventListener('click', () => {
    if (spec.taskId !== null) {
      setParked(projectId, spec.taskId, false);
    }
  });
  return el('li', { class: 'card turn-item card-parked', id: spec.anchor, tabindex: '-1', 'data-task': spec.taskId ?? undefined }, el('span', { class: 'mono muted' }, spec.heading), ' ', el('span', { class: 'muted' }, 'Not yet, as you chose in this browser. It still waits for you.'), ' ', back);
}

function bodyEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement {
  return el(
    'div',
    { class: 'card-body' },
    el('div', { class: 'card-left' }, ...spec.left.map((section) => sectionEl(projectId, cardKey, section))),
    spec.right === null ? null : el('div', { class: 'card-right' }, factsEl(spec.right.title, spec.right.lines)),
  );
}

function actionsEl(projectId: string, cardKey: string, spec: CardSpec): HTMLElement | null {
  return spec.buttons.length === 0 ? null : el('div', { class: 'card-actions' }, buttonsEl(projectId, cardKey, spec), workerPickEl(projectId, cardKey, spec), identityEl(projectId, cardKey, spec));
}

function introEls(spec: CardSpec): (HTMLElement | null)[] {
  return [
    spec.subject === null ? null : el('p', { class: 'turn-subject' }, spec.subject),
    spec.steps.length === 0 ? null : stepsEl(spec.steps),
    spec.problem === null ? null : problemEl(spec.problem.sentence, spec.problem.code, 'stage'),
    spec.intro === null ? null : el('p', { class: 'card-intro' }, spec.intro),
  ];
}

function headEl(spec: CardSpec): HTMLElement {
  return el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, spec.tag), el('h3', { class: 'turn-title' }, spec.heading), spec.taskId === null ? null : el('code', { class: 'task-id mono' }, spec.taskId));
}

/** One card of the inbox: what the part is, which step it is at, what the button does and what follows. */
export function taskCardEl(projectId: string, spec: CardSpec): HTMLLIElement {
  if (spec.taskId !== null && isParked(projectId, spec.taskId)) {
    return parkedEl(projectId, spec);
  }
  const cardKey = `card:${spec.taskId ?? spec.key}`;
  return el(
    'li',
    { class: `card turn-item task-card${spec.tag === 'YOUR TURN' ? '' : ' turn-blocked'}`, id: spec.anchor, tabindex: '-1', 'data-task': spec.taskId ?? undefined, 'data-feature-card': spec.taskId === null ? spec.key : undefined },
    headEl(spec),
    ...introEls(spec),
    bodyEl(projectId, cardKey, spec),
    failureEl(projectId, cardKey),
    actionsEl(projectId, cardKey, spec),
    sendBackEl(projectId, cardKey, spec),
    detailsEl(projectId, spec),
  );
}
