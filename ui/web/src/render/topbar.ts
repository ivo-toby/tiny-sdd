import { el } from '../dom.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { currentTheme } from '../theme.js';
import { breadcrumbNav, crumbsOf } from './breadcrumb.js';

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

/** The brand, the trail to where the operator is (project, view), the connection, the theme and the way out. */
export function createTopbar(actions: TopbarActions): Topbar {
  const trail = new Region(el('div', { class: 'topbar-trail' }));
  const connection = el('span', { class: 'conn', role: 'status' });
  const theme = el('button', { type: 'button', class: 'button ghost' });
  theme.addEventListener('click', actions.toggleTheme);
  const logout = el('button', { type: 'button', class: 'button ghost' }, 'Log out');
  logout.addEventListener('click', actions.signOut);
  const right = el('div', { class: 'topbar-right' }, connection, theme, logout);
  const root = el('header', { class: 'topbar' }, el('div', { class: 'topbar-inner' }, el('a', { class: 'brand', href: '/' }, 'tiny-sdd'), trail.root, right));
  return {
    root,
    update(state) {
      const authed = state.authed === true;
      logout.hidden = !authed;
      const crumbs = authed ? crumbsOf(state) : [];
      trail.set(crumbs, () => (crumbs.length === 0 ? [] : [breadcrumbNav(crumbs)]));
      const live = authed && state.connection !== 'idle';
      connection.hidden = !live;
      if (connection.getAttribute('data-state') !== state.connection) {
        connection.setAttribute('data-state', state.connection);
        connection.replaceChildren(el('span', { class: 'conn-dot', 'aria-hidden': 'true' }), CONNECTION_TEXT[state.connection]);
      }
      theme.textContent = currentTheme() === 'dark' ? 'Light theme' : 'Dark theme';
    },
  };
}
