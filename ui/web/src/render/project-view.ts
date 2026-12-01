import { commandBlock, el, mono } from '../dom.js';
import { isRepairable, unavailableFix } from '../hints.js';
import { repairPath } from '../routes.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { createConversationsSection } from './conversations-section.js';
import { createTaskPanel } from './task-panel.js';
import { updateOverview, type OverviewRegions } from './overview.js';

export interface ProjectView {
  readonly root: HTMLElement;
  update(state: State): void;
}

function titled(id: string, title: string, region: Region, attrs: Record<string, string> = {}): HTMLElement {
  return el('section', { class: 'block', 'aria-labelledby': id, ...attrs }, el('h2', { id, class: 'block-title' }, title), region.root);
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

export function createProjectView(): ProjectView {
  const regions: OverviewRegions = {
    stage: new Region(el('div', { class: 'stage' })),
    turn: new Region(el('div', { class: 'turn', 'aria-live': 'polite' })),
    tasks: new Region(el('div', { class: 'tasks' })),
    usage: new Region(el('div', { class: 'usage' })),
  };
  const notice = new Region(el('div', { class: 'notice' }));
  const heading = el('h1', { class: 'page-title' });
  const path = el('p', { class: 'project-path' });
  const content = el('div', { class: 'content' }, el('div', { class: 'stage-wrap' }, regions.stage.root), titled('turn-title', 'Your turn', regions.turn), titled('tasks-title', 'Tasks', regions.tasks), titled('usage-title', 'Usage', regions.usage));
  const panel = createTaskPanel();
  const conversations = createConversationsSection();
  regions.tasks.root.closest('section')?.before(conversations.root);
  const root = el('div', { class: 'project' }, el('div', { class: 'main' }, el('header', { class: 'project-head' }, heading, path), notice.root, content), panel.root);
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
      }
      conversations.update(state);
      panel.update(state);
    },
  };
}
