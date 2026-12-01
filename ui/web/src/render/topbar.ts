import { el } from '../dom.js';
import { formatClock } from '../format.js';
import { projectPath } from '../routes.js';
import type { State } from '../store.js';
import { currentTheme } from '../theme.js';

export interface TopbarActions {
  readonly navigate: (path: string) => void;
  readonly signOut: () => void;
  readonly toggleTheme: () => void;
}

export interface Topbar {
  readonly root: HTMLElement;
  update(state: State): void;
}

const CONNECTION_TEXT = { idle: '', live: 'live', reconnecting: 'reconnecting', offline: 'offline' } as const;

function openProjectId(state: State): string {
  return state.route.name === 'project' || state.route.name === 'task' || state.route.name === 'run' ? state.route.projectId : '';
}

function fillSwitcher(select: HTMLSelectElement, state: State): void {
  const open = openProjectId(state);
  const projects = state.projects ?? [];
  const key = JSON.stringify([open, projects.map((project) => [project.id, project.name])]);
  if (select.getAttribute('data-key') === key) {
    return;
  }
  select.setAttribute('data-key', key);
  const mark = (id: string): Record<string, string> => (id === open ? { selected: '' } : {});
  select.replaceChildren(el('option', { value: '', ...mark('') }, 'All projects'), ...projects.map((project) => el('option', { value: project.id, ...mark(project.id) }, project.name)));
}

export function createTopbar(actions: TopbarActions): Topbar {
  const switcher = el('select', { id: 'project-switcher', class: 'switcher' });
  switcher.addEventListener('change', () => {
    actions.navigate(switcher.value === '' ? '/' : projectPath(switcher.value));
  });
  const connection = el('span', { class: 'conn', role: 'status' });
  const refreshed = el('span', { class: 'refreshed muted' });
  const theme = el('button', { type: 'button', class: 'button ghost' });
  theme.addEventListener('click', actions.toggleTheme);
  const logout = el('button', { type: 'button', class: 'button ghost' }, 'Log out');
  logout.addEventListener('click', actions.signOut);
  const switchLabel = el('label', { class: 'switch-label', for: 'project-switcher' }, el('span', { class: 'visually-hidden' }, 'Project'), switcher);
  const right = el('div', { class: 'topbar-right' }, connection, refreshed, theme, logout);
  const root = el('header', { class: 'topbar' }, el('div', { class: 'topbar-inner' }, el('a', { class: 'brand', href: '/' }, 'tiny-sdd-ui'), switchLabel, right));
  return {
    root,
    update(state) {
      const authed = state.authed === true;
      switchLabel.hidden = !authed;
      logout.hidden = !authed;
      fillSwitcher(switcher, state);
      const live = authed && state.connection !== 'idle';
      connection.hidden = !live;
      if (connection.getAttribute('data-state') !== state.connection) {
        connection.setAttribute('data-state', state.connection);
        connection.replaceChildren(el('span', { class: 'conn-dot', 'aria-hidden': 'true' }), CONNECTION_TEXT[state.connection]);
      }
      const stamp = state.snapshot?.refreshedAt ?? null;
      refreshed.hidden = !live || stamp === null;
      refreshed.replaceChildren('updated ', el('time', { class: 'mono', datetime: stamp ?? '' }, stamp === null ? '' : formatClock(stamp)));
      theme.textContent = currentTheme() === 'dark' ? 'Light theme' : 'Dark theme';
    },
  };
}
