import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { changesPath } from '../diff/paths.js';
import { featuresWithChanges, runOfTask } from '../diff/subject.js';
import { el, mono, muted } from '../dom.js';
import { runPath } from '../routes.js';

function taskRows(snapshot: ProjectSnapshotData): HTMLTableRowElement[] {
  return snapshot.tasks.flatMap((task) => {
    const runId = runOfTask(task);
    if (runId === null) {
      return [];
    }
    const kind = task.applied === null ? 'accepted' : 'applied';
    return [
      el(
        'tr',
        {},
        el('td', { class: 'c-task-id' }, mono(task.id, 'task-id')),
        el('td', { class: 'c-feature', 'data-label': 'Feature' }, task.feature === null ? muted('–') : mono(task.feature)),
        el('td', { class: 'c-run-id', 'data-label': `From the ${kind} run` }, el('a', { class: 'mono', href: runPath(snapshot.id, runId) }, runId)),
        el('td', { class: 'c-go' }, el('a', { class: 'button small', href: changesPath(snapshot.id, { kind: 'task', id: task.id }), 'aria-label': `Changes of task ${task.id}` }, 'Open diff')),
      ),
    ];
  });
}

/** Entries to the diff views: one per feature, one per task whose run was applied or accepted. */
export function changesNodes(snapshot: ProjectSnapshotData): Node[] {
  const features = featuresWithChanges(snapshot.tasks);
  const rows = taskRows(snapshot);
  if (rows.length === 0) {
    return [el('div', { class: 'panel empty' }, el('p', {}, 'No changes to show yet.'), el('p', { class: 'muted' }, 'A task shows its changes once its run is applied or accepted. The changes of one run are linked from its run view.'))];
  }
  const nodes: Node[] = [];
  if (features.length > 0) {
    nodes.push(el('section', { class: 'changes-block', 'aria-label': 'Changes by feature' }, el('h2', { class: 'section-label mono' }, 'BY FEATURE'), el('ul', { class: 'feature-changes-list' }, ...features.map((name) => el('li', {}, el('a', { class: 'button', href: changesPath(snapshot.id, { kind: 'feature', id: name }) }, mono(name)))))));
  }
  const head = ['Task', 'Feature', 'Run', ''];
  nodes.push(el('section', { class: 'changes-block', 'aria-label': 'Changes by task' }, el('h2', { class: 'section-label mono' }, 'BY TASK'), el('table', { class: 'grid changes-index' }, el('thead', {}, el('tr', {}, ...head.map((name) => el('th', { scope: 'col' }, name)))), el('tbody', {}, ...rows))));
  return nodes;
}
