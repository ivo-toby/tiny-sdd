import { el } from '../dom.js';
import type { StepModel, StepState } from '../stage-model.js';

const STATE_WORDS: Readonly<Record<StepState, string>> = { done: 'done', now: 'now', problem: 'stopped here', todo: 'not yet' };

function stepEl(step: StepModel): HTMLLIElement {
  const here = step.state === 'now' || step.state === 'problem';
  return el(
    'li',
    { class: `step step-${step.state}`, ...(here ? { 'aria-current': 'step' } : {}) },
    el('span', { class: 'step-who mono' }, `${String(step.number)} · ${step.who}`),
    el('b', {}, step.what),
    el('span', { class: 'visually-hidden' }, ` (${STATE_WORDS[step.state]})`),
    step.detail === null ? null : el('span', { class: 'step-detail' }, step.detail),
  );
}

/** The steps of a task, the current one marked and the finished ones done. */
export function stepsEl(steps: readonly StepModel[]): HTMLOListElement {
  return el('ol', { class: 'steps', 'aria-label': 'The steps of this part' }, ...steps.map(stepEl));
}
