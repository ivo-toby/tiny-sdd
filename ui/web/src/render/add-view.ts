import { el, mono } from '../dom.js';
import { repairPath } from '../routes.js';
import type { State } from '../store.js';
import { createSetupFlow, type FlowActions } from './setup-flow.js';

export interface AddView {
  readonly root: HTMLElement;
  update(state: State): void;
}

function backLink(): HTMLElement {
  return el('p', {}, el('a', { href: '/' }, 'Back to the project list'));
}

/** `/add` starts from a path; `/p/ID/repair` starts from the registered project's folder. */
export function createAddView(actions: FlowActions): AddView {
  const flow = createSetupFlow(actions);
  const heading = el('h1', {});
  const intro = el('p', { class: 'muted' });
  const gone = el('div', { class: 'panel' }, el('p', {}, 'No registered project has that id.'), backLink());
  const root = el('section', { class: 'page-section' }, heading, intro, flow.root, gone);
  let started: string | undefined;
  const show = (flowShown: boolean): void => {
    flow.root.hidden = !flowShown;
    gone.hidden = flowShown;
  };
  return {
    root,
    update(state) {
      const { route } = state;
      if (route.name === 'add') {
        heading.textContent = 'Add project';
        intro.replaceChildren('Register a project folder. If the folder is new or not ready, this page can prepare it.');
        show(true);
        if (started !== route.name) {
          started = route.name;
          flow.start(null);
        }
      } else if (route.name === 'repair') {
        const project = state.projects?.find((item) => item.id === route.projectId);
        heading.textContent = project === undefined ? 'Repair project' : `Repair ${project.name}`;
        intro.replaceChildren(project === undefined ? '' : mono(project.path, 'muted'));
        show(project !== undefined || state.projects === null);
        if (project !== undefined && started !== repairPath(project.id)) {
          started = repairPath(project.id);
          flow.start(project.path);
        }
      } else {
        started = undefined;
      }
    },
  };
}
