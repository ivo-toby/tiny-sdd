import type { ActionPlan } from '../actions.js';
import { el } from '../dom.js';

/** The worker picker of an action when the project has more than one worker; null otherwise. */
export function workerPickEl(plan: ActionPlan, value: string, dataKey: string, onChange: (value: string) => void): HTMLElement | null {
  const pick = plan.workerChoice;
  if (pick === undefined) {
    return null;
  }
  const selected = value === '' ? pick.value : value;
  const select = el(
    'select',
    { name: 'worker', 'data-key': dataKey },
    ...(pick.value === '' ? [el('option', { value: '' }, 'Choose a worker…')] : []),
    ...pick.options.map((option) => el('option', { value: option.value }, option.label)),
  );
  select.value = selected;
  select.addEventListener('change', () => {
    onChange(select.value);
  });
  return el('label', { class: 'action-field worker-choice' }, el('span', { class: 'field-label' }, 'Worker'), select);
}
