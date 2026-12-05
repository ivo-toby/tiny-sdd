import type { Task } from '../../../src/api/contract.js';
import { changesPath } from '../diff/paths.js';
import { runOfTask } from '../diff/subject.js';
import { el, label, mono } from '../dom.js';

/** The "Changes" section of the task panel: a link to the change of the applied or accepted run; nothing before there is one. */
export function changesSection(projectId: string, task: Task): HTMLElement | null {
  const runId = runOfTask(task);
  if (runId === null) {
    return null;
  }
  const kind = task.applied === null ? 'accepted' : 'applied';
  return el(
    'section',
    { class: 'detail-section', 'aria-label': 'Changes' },
    label('Changes'),
    el('p', {}, el('a', { class: 'button small', href: changesPath(projectId, { kind: 'task', id: task.id }) }, 'Changes of the whole task'), ' ', el('span', { class: 'muted' }, `from the ${kind} run `), mono(runId)),
  );
}
