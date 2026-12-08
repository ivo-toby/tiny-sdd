import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { commandBlock, el, mono } from '../dom.js';
import { isRepairable, unavailableFix } from '../hints.js';
import { Region } from '../region.js';
import { repairPath, type ProjectViewName } from '../routes.js';
import { taskRows } from '../rows.js';
import type { State } from '../store.js';
import { usageRows } from '../usage.js';
import { changesNodes } from './changes-list.js';
import { createConversationsSection } from './conversations-section.js';
import { createFeaturesView } from './features-view.js';
import { createInboxView } from './inbox.js';
import { createSettingsView } from './settings-view.js';
import { runsTable } from './runs-view.js';
import { createTaskPanel } from './task-panel.js';
import { taskTable } from './task-table.js';
import { usageTable } from './usage-table.js';

export interface ProjectView {
  readonly root: HTMLElement;
  update(state: State): void;
}

function repairLink(code: string, projectId: string): Node | null {
  return isRepairable(code) ? el('p', {}, el('a', { class: 'button small', href: repairPath(projectId) }, 'Repair this project')) : null;
}

function problemNodes(state: State, projectId: string): Node[] {
  const error = state.snapshotError;
  if (error === null) {
    return [el('p', { class: 'muted' }, 'Loading project…')];
  }
  const reason = state.projects?.find((project) => project.id === projectId)?.reason;
  const fix = reason === undefined ? null : unavailableFix(reason.code, projectId, state.projects?.find((project) => project.id === projectId)?.path ?? '');
  return [
    el(
      'div',
      { class: 'panel' },
      el('p', { class: 'file-error' }, `${error.message} `, mono(error.code, 'muted')),
      reason !== undefined && repairLink(reason.code, projectId),
      fix === null ? null : commandBlock(fix, 'fix the project'),
    ),
  ];
}

export interface ProjectViewActions {
  readonly closeTask: () => void;
}

function viewShell(title: string, ...body: Node[]): HTMLElement {
  return el('div', { class: 'view', hidden: '' }, el('div', { class: 'view-head' }, el('h1', { class: 'view-title' }, title)), ...body);
}

interface Regions {
  readonly tasks: Region;
  readonly runs: Region;
  readonly changes: Region;
  readonly usage: Region;
}

/** Redraws a view's content only when its data changed. */
function fillRegions(regions: Regions, snapshot: ProjectSnapshotData, selected: string | null): void {
  const rows = taskRows(snapshot);
  const rowKey = rows.map((row) => [row.task.id, row.task.status, row.pill, row.waitsFor, row.worker, row.model, row.launch?.id, row.launch?.startedAt, row.launch?.runId, row.task.title, row.task.feature]);
  const usageList = usageRows(snapshot);
  regions.tasks.set([rowKey, selected], () => taskTable(snapshot.id, rows, selected));
  regions.runs.set(snapshot.launches.map((launch) => [launch.id, launch.state, launch.runId, launch.outcome, launch.finishedAt, launch.errorCode, launch.worker]), () => runsTable(snapshot));
  regions.changes.set(snapshot.tasks.map((task) => [task.id, task.feature, task.applied?.runId, task.review?.appliedFromRun?.runId, task.review?.verdict]), () => changesNodes(snapshot));
  regions.usage.set(usageList, () => usageTable(usageList));
}

/** The project's views side by side, one shown at a time; the task panel opens over the tasks view. */
export function createProjectView(actions: ProjectViewActions): ProjectView {
  const inbox = createInboxView();
  const featuresView = createFeaturesView();
  const tasks = new Region(el('div', { class: 'tasks' }));
  const runs = new Region(el('div', { class: 'runs' }));
  const changes = new Region(el('div', { class: 'changes' }));
  const usage = new Region(el('div', { class: 'usage' }));
  const conversations = createConversationsSection();
  const tasksView = viewShell('Work log', tasks.root);
  const runsView = viewShell('Runs', runs.root);
  const conversationsView = viewShell('Conversations', conversations.root);
  const changesView = viewShell('Changes', changes.root);
  const usageView = viewShell('Usage', usage.root);
  const settingsView = createSettingsView('project');
  const views: Readonly<Record<ProjectViewName, HTMLElement>> = { inbox: inbox.root, features: featuresView.root, tasks: tasksView, runs: runsView, conversations: conversationsView, changes: changesView, usage: usageView, settings: settingsView.root };
  const notice = new Region(el('div', { class: 'notice' }));
  const content = el('div', { class: 'content' }, ...Object.values(views));
  const main = el('div', { class: 'main' }, notice.root, content);
  const panel = createTaskPanel({ close: actions.closeTask }, main);
  const root = el('div', { class: 'project' }, main, panel.root);

  const regions = { tasks, runs, changes, usage };

  return {
    root,
    update(state) {
      const { route, snapshot } = state;
      if (route.name !== 'project' && route.name !== 'task') {
        return;
      }
      const shown: ProjectViewName = route.name === 'task' ? 'tasks' : route.view;
      root.setAttribute('data-view', shown);
      for (const [name, node] of Object.entries(views)) {
        node.hidden = name !== shown;
      }
      content.hidden = snapshot === null;
      notice.set(snapshot === null ? [state.snapshotError, state.projects] : null, () => (snapshot === null ? problemNodes(state, route.projectId) : []));
      if (snapshot !== null) {
        inbox.update(snapshot);
        fillRegions(regions, snapshot, route.name === 'task' ? route.taskId : null);
      }
      conversations.update(state);
      featuresView.update(state);
      settingsView.update(state);
      panel.update(state);
    },
  };
}
