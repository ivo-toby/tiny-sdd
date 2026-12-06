import { conversations } from '../conversation-store.js';
import { el } from '../dom.js';
import { formatClock } from '../format.js';
import { shellProjectId, viewOfRoute, viewPath, type ProjectViewName } from '../routes.js';
import { navCounts, statusFacts, type NavCount, type NavCounts, type StatusFacts } from '../shell-model.js';
import type { State } from '../store.js';

export interface Shell {
  /** The navigation, the slot for the view and the status line. */
  readonly root: HTMLElement;
  /** Where the view of the route goes. */
  readonly content: HTMLElement;
  update(state: State): void;
}

interface Entry {
  readonly view: ProjectViewName;
  readonly label: string;
}

const MAIN_ENTRIES: readonly Entry[] = [
  { view: 'inbox', label: 'Inbox' },
  { view: 'features', label: 'Features' },
  { view: 'tasks', label: 'Tasks' },
  { view: 'runs', label: 'Runs' },
  { view: 'conversations', label: 'Conversations' },
  { view: 'changes', label: 'Changes' },
  { view: 'usage', label: 'Usage' },
];
const SETTINGS: Entry = { view: 'settings', label: 'Settings' };

interface Link {
  readonly view: ProjectViewName;
  readonly anchor: HTMLAnchorElement;
  readonly count: HTMLSpanElement;
}

function linkOf(entry: Entry): Link {
  const count = el('span', { class: 'nav-count mono' });
  const anchor = el('a', { class: 'nav-link' }, el('span', { class: 'nav-label' }, entry.label), count);
  return { view: entry.view, anchor, count };
}

function showCount(count: HTMLSpanElement, value: NavCount | null): void {
  count.toggleAttribute('hidden', value === null);
  count.setAttribute('class', `nav-count mono nav-count-${value?.tone ?? 'quiet'}`);
  count.replaceChildren(value?.text ?? '');
}

function markLinks(links: readonly Link[], state: State, projectId: string, counts: NavCounts): void {
  const current = viewOfRoute(state.route);
  for (const link of links) {
    link.anchor.setAttribute('href', viewPath(projectId, link.view));
    if (link.view === current) {
      link.anchor.setAttribute('aria-current', 'page');
    } else {
      link.anchor.removeAttribute('aria-current');
    }
    showCount(link.count, link.view === 'settings' ? null : counts[link.view]);
  }
}

function statusNodes(projectId: string, facts: StatusFacts | null, stamp: string | null): Node[] {
  const project = el('span', { class: 'statusline-project', title: facts?.path }, facts?.project ?? projectId);
  const left = facts === null ? [] : [facts.feature, facts.review, facts.autoAccept].map(fact);
  const right = [fact(facts?.tokens ?? null), stamp === null ? null : el('span', {}, 'updated ', el('time', { datetime: stamp }, formatClock(stamp)))];
  return [project, ...left, el('span', { class: 'statusline-spacer' }), ...right].filter((node) => node !== null);
}

function fact(text: string | null): HTMLSpanElement | null {
  return text === null ? null : el('span', {}, text);
}

/** The frame of a project: navigation to its views on the left (above the view on a narrow screen) and a status line below. */
export function createShell(): Shell {
  const main = MAIN_ENTRIES.map(linkOf);
  const settings = linkOf(SETTINGS);
  const links = [...main, settings];
  const nav = el('nav', { class: 'shell-nav', 'aria-label': 'Project views' }, ...main.map((link) => link.anchor), el('div', { class: 'nav-divider', role: 'separator' }), settings.anchor);
  const content = el('div', { class: 'shell-content' });
  const status = el('footer', { class: 'statusline mono', 'aria-label': 'Project status' });
  const root = el('div', { class: 'shell' }, nav, content, status);
  let lastStatus = '';
  return {
    root,
    content,
    update(state) {
      const projectId = shellProjectId(state.route);
      if (projectId === null) {
        return;
      }
      const snapshot = state.snapshot?.id === projectId ? state.snapshot : null;
      const list = conversations.list.projectId === projectId ? conversations.list.conversations : null;
      const counts = navCounts(snapshot, list === null ? null : list.length);
      markLinks(links, state, projectId, counts);
      nav.inert = state.route.name === 'task';
      const facts = snapshot === null ? null : statusFacts(snapshot.name, snapshot);
      const stamp = snapshot?.refreshedAt ?? null;
      const key = JSON.stringify([projectId, facts, stamp]);
      if (key !== lastStatus) {
        lastStatus = key;
        status.replaceChildren(...statusNodes(projectId, facts, stamp));
      }
    },
  };
}
