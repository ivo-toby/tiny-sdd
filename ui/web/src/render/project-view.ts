import { commandBlock, el, mono } from '../dom.js';
import { helpButton } from '../help.js';
import type { HelpKey } from '../help-texts.js';
import { createFirstVisitHint } from './first-visit.js';
import { isRepairable, unavailableFix } from '../hints.js';
import { repairPath } from '../routes.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { createConversationsSection } from './conversations-section.js';
import { featureChangesNodes } from './diff-entries.js';
import { createTaskPanel } from './task-panel.js';
import { updateOverview, type OverviewRegions } from './overview.js';

export interface ProjectView {
  readonly root: HTMLElement;
  update(state: State): void;
}

function titled(id: string, title: string, region: Region, help: HelpKey | null = null): HTMLElement {
  return el('section', { class: 'block', 'aria-labelledby': id }, el('h2', { id, class: 'block-title' }, title, help === null ? null : ' ', help === null ? null : helpButton(help)), region.root);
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

export function createProjectView(actions: ProjectViewActions): ProjectView {
  const regions: OverviewRegions = {
    stage: new Region(el('div', { class: 'stage' })),
    turn: new Region(el('div', { class: 'turn', 'aria-live': 'polite' })),
    tasks: new Region(el('div', { class: 'tasks' })),
    usage: new Region(el('div', { class: 'usage' })),
  };
  const notice = new Region(el('div', { class: 'notice' }));
  const featureChanges = new Region(el('div', { class: 'feature-changes-wrap' }));
  const heading = el('h1', { class: 'page-title' });
  const path = el('p', { class: 'project-path' });
  const content = el('div', { class: 'content' }, createFirstVisitHint(), el('div', { class: 'stage-wrap' }, regions.stage.root), featureChanges.root, titled('turn-title', 'Your turn', regions.turn, 'your-turn'), titled('tasks-title', 'Tasks', regions.tasks), titled('usage-title', 'Usage', regions.usage));
  const main = el('div', { class: 'main' }, el('header', { class: 'project-head' }, heading, path), notice.root, content);
  const panel = createTaskPanel({ close: actions.closeTask }, main);
  const conversations = createConversationsSection();
  regions.tasks.root.closest('section')?.before(conversations.root);
  const root = el('div', { class: 'project' }, main, panel.root);
  return {
    root,
    update(state) {
      const { route, snapshot } = state;
      if (route.name !== 'project' && route.name !== 'task') {
        return;
      }
      root.setAttribute('data-view', route.name === 'task' ? 'task' : 'overview');
      heading.textContent = snapshot?.name ?? route.projectId;
      path.replaceChildren(snapshot === null ? '' : mono(snapshot.path, 'muted'));
      content.hidden = snapshot === null;
      notice.set(snapshot === null ? [state.snapshotError, state.projects] : null, () => (snapshot === null ? problemNodes(state, route.projectId) : []));
      if (snapshot !== null) {
        updateOverview(regions, snapshot, route.name === 'task' ? route.taskId : null);
        featureChanges.set(snapshot.tasks.map((task) => [task.feature, task.applied?.runId, task.review?.appliedFromRun?.runId, task.review?.verdict]), () => featureChangesNodes(snapshot));
      }
      conversations.update(state);
      panel.update(state);
    },
  };
}
