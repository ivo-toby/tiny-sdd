import { actionState } from '../action-state.js';
import { el } from '../dom.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { headerNodes, launchOf, noticeNodes, problemPanel } from './run-header.js';
import { createRunList } from './run-list.js';

export interface RunViewActions {
  readonly reconnect: () => void;
}

export interface RunView {
  readonly root: HTMLElement;
  update(state: State): void;
}

export function createRunView(actions: RunViewActions): RunView {
  const head = new Region(el('header', { class: 'run-head' }));
  const notices = new Region(el('div', { class: 'run-notices', 'aria-live': 'polite' }));
  const failure = new Region(el('div', { class: 'run-failure' }));
  const list = createRunList();
  const root = el('section', { class: 'run' }, head.root, notices.root, failure.root, list.root, list.jump);
  return {
    root,
    update(state) {
      const { route, run } = state;
      if (route.name !== 'run' || run.key === null) {
        return;
      }
      const { projectId, runId } = route;
      const launch = launchOf(state, runId);
      const panel = problemPanel(run, projectId);
      head.set([run.info, run.counts, run.complete, launch?.state, launch?.worker, launch?.task, launch?.errorCode, launch?.errorMessage, launch?.outcome, actionState.version], () => headerNodes(state, run, projectId, runId));
      notices.set([run.problem, run.stream], () => noticeNodes(run, actions.reconnect));
      failure.set([run.infoError, run.streamError], () => (panel === null ? [] : [panel]));
      list.root.hidden = panel !== null && run.rows.length === 0;
      list.update(run, panel !== null);
    },
  };
}
