import { actionState } from '../action-state.js';
import { el, mono } from '../dom.js';
import { Region } from '../region.js';
import { shellProjectId } from '../routes.js';
import { formatClock } from '../format.js';
import type { State } from '../store.js';
import { noticeNodes } from './action-control.js';
import { createAddView } from './add-view.js';
import { createConversationView } from './conversation-view.js';
import { createFeaturePage } from './feature-page.js';
import { createIdeaPage } from './idea-page.js';
import { createLoosePage } from './loose-page.js';
import { createChangesView } from './diff-view.js';
import { loginView, type SignIn } from './login.js';
import { createProjectsView } from './projects.js';
import { createProjectView } from './project-view.js';
import { createRunView } from './run-view.js';
import { createSettingsView } from './settings-view.js';
import { createShell } from './shell.js';
import { createTopbar, type TopbarActions } from './topbar.js';

export interface AppActions extends TopbarActions {
  readonly closeTask: () => void;
  readonly signIn: SignIn;
  readonly reconnectRun: () => void;
}

export interface App {
  update(state: State): void;
}

type ViewName = 'loading' | 'login' | 'projects' | 'add' | 'project' | 'run' | 'conversation' | 'changes' | 'feature' | 'idea' | 'loose' | 'settings' | 'not-found';

function notFound(): HTMLElement {
  return el('section', { class: 'page-section' }, el('h1', {}, 'Not found'), el('p', { class: 'muted' }, 'This address is not a page of tiny-sdd-ui. ', el('a', { href: '/' }, 'Go to the project list'), '.'));
}

function restartedNode(): Node {
  const reload = el('button', { type: 'button', class: 'button small' }, 'Reload the page');
  reload.addEventListener('click', () => {
    window.location.reload();
  });
  return el('div', { class: 'noticebar', role: 'status' }, el('div', { class: 'errorbar-inner noticebar-inner' }, 'The daemon was started again since you opened this page, so this page may be an older version. ', reload));
}

function bannerNodes(state: State): Node[] {
  const restarted = state.daemonRestarted ? [restartedNode()] : [];
  const error = state.snapshot?.lastError ?? null;
  if (error === null) {
    return restarted;
  }
  return [
    ...restarted,
    el('div', { class: 'errorbar' }, el('div', { class: 'errorbar-inner' }, `The ${error.part} of this project could not be refreshed at ${formatClock(error.at)}: ${error.failure.message} `, mono(error.failure.code))),
  ];
}

function viewNameOf(state: State): ViewName {
  if (state.authed === null) {
    return 'loading';
  }
  if (!state.authed) {
    return 'login';
  }
  const { name } = state.route;
  if (name === 'task') {
    return 'project';
  }
  return name === 'repair' ? 'add' : name;
}

interface Parts {
  readonly views: Readonly<Record<ViewName, HTMLElement>>;
  /** The views that follow the state, each drawing itself. */
  readonly updates: readonly ((state: State) => void)[];
}

function createParts(actions: AppActions): Parts {
  const projects = createProjectsView();
  const project = createProjectView({ closeTask: actions.closeTask });
  const add = createAddView({ navigate: actions.navigate });
  const run = createRunView({ reconnect: actions.reconnectRun });
  const conversation = createConversationView();
  const changes = createChangesView();
  const featurePage = createFeaturePage();
  const ideaPage = createIdeaPage();
  const loosePage = createLoosePage();
  const settings = createSettingsView('global');
  const views = { loading: el('p', { class: 'muted pad' }, 'Loading…'), login: loginView(actions.signIn), projects: projects.root, add: add.root, project: project.root, run: run.root, conversation: conversation.root, changes: changes.root, feature: featurePage.root, idea: ideaPage.root, loose: loosePage.root, settings: settings.root, 'not-found': notFound() };
  return { views, updates: [projects, add, project, run, conversation, changes, featurePage, ideaPage, loosePage, settings].map((view) => (state) => {
      view.update(state);
    }) };
}

/** Puts the topbar, the error banner and the view of the current route into `root`. */
export function mountApp(root: HTMLElement, actions: AppActions): App {
  const topbar = createTopbar(actions);
  const banner = el('div', { class: 'banner' });
  const notice = new Region(el('div', { class: 'action-notices', 'aria-live': 'polite' }));
  const shell = createShell();
  const main = el('main', { id: 'main', class: 'main-area', tabindex: '-1' });
  const { views, updates } = createParts(actions);
  let shown: ViewName | undefined;
  let inShell = false;
  root.append(el('a', { class: 'skip-link', href: '#main' }, 'Skip to content'), topbar.root, banner, notice.root, main);
  return {
    update(state) {
      const name = state.authed === true && state.route.name === 'not-found' ? 'not-found' : viewNameOf(state);
      const framed = state.authed === true && shellProjectId(state.route) !== null;
      if (name !== shown || framed !== inShell) {
        shown = name;
        inShell = framed;
        main.classList.toggle('main-shell', framed);
        if (framed) {
          shell.content.replaceChildren(views[name]);
          main.replaceChildren(shell.root);
        } else {
          main.replaceChildren(views[name]);
        }
      }
      topbar.update(state);
      if (framed) {
        shell.update(state);
      }
      banner.replaceChildren(...bannerNodes(state));
      // While the task panel is open it shows the notices itself, above the backdrop.
      const inPanel = state.route.name === 'task';
      notice.set([actionState.version, state.authed, inPanel], () => (inPanel ? [] : noticeNodes()));
      updates.forEach((update) => {
        update(state);
      });
    },
  };
}
