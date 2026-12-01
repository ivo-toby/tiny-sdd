import type { ProjectSnapshotData, Task } from '../../../src/api/contract.js';
import { changesPath } from '../diff/paths.js';
import { featuresWithChanges, runOfTask } from '../diff/subject.js';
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

/** One link per feature that has an applied or accepted run, in the overview; null when none has. */
export function featureChangesNodes(snapshot: ProjectSnapshotData): Node[] {
  const names = featuresWithChanges(snapshot.tasks);
  if (names.length === 0) {
    return [];
  }
  const links = names.map((name) => el('li', {}, el('a', { class: 'button small', href: changesPath(snapshot.id, { kind: 'feature', id: name }) }, mono(name))));
  return [el('div', { class: 'feature-changes' }, el('h3', { class: 'label' }, 'Changes by feature'), el('ul', { class: 'feature-changes-list' }, ...links))];
}
