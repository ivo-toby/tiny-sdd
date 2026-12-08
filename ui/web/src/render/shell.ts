import { el } from '../dom.js';
import { features } from '../features-store.js';
import { formatClock } from '../format.js';
import { shellProjectId, viewOfRoute, viewPath, featurePath, type ProjectViewName } from '../routes.js';
import { navCounts, statusFacts, type NavCount, type NavCounts, type StatusFacts } from '../shell-model.js';
import type { ProjectView } from '../model.js';
import type { State } from '../store.js';
import { featureTitle } from '../feature-board.js';

const LABEL_CLASS = 'nav-label';
const ARIA_CURRENT = 'aria-current';

export interface Shell {
  /** The navigation, the slot for the view and the status line. */
  readonly root: HTMLElement;
  /** Where the view of the route goes. */
  readonly content: HTMLElement;
  update(state: State): void;
}

type NavView = Extract<ProjectViewName, 'inbox' | 'features' | 'tasks' | 'runs' | 'usage' | 'settings'>;

interface Entry {
  readonly view: NavView;
  readonly label: string;
}

const TOP_ENTRIES: readonly Entry[] = [
  { view: 'inbox', label: 'Inbox' },
  { view: 'features', label: 'Features' },
];
/** The group of the project: the log of its parts, the runs and the use. */
const PROJECT_ENTRIES: readonly Entry[] = [
  { view: 'tasks', label: 'Work log' },
  { view: 'runs', label: 'Runs' },
  { view: 'usage', label: 'Usage' },
];
const SETTINGS: Entry = { view: 'settings', label: 'Settings' };

interface Link {
  readonly view: NavView;
  readonly anchor: HTMLAnchorElement;
  readonly count: HTMLSpanElement;
}

function linkOf(entry: Entry): Link {
  const count = el('span', { class: 'nav-count mono' });
  const anchor = el('a', { class: 'nav-link' }, el('span', { class: LABEL_CLASS }, entry.label), count);
  return { view: entry.view, anchor, count };
}

function showCount(count: HTMLSpanElement, value: NavCount | null): void {
  count.toggleAttribute('hidden', value === null);
  count.setAttribute('class', `nav-count mono nav-count-${value?.tone ?? 'quiet'}`);
  count.replaceChildren(value?.text ?? '');
}

/** The entry of the page the operator is on counts as the current one only when no deeper entry (the open feature) says so. */
function markLinks(links: readonly Link[], at: { readonly state: State; readonly projectId: string; readonly deeper: boolean }, counts: NavCounts): void {
  const current = viewOfRoute(at.state.route);
  for (const link of links) {
    link.anchor.setAttribute('href', viewPath(at.projectId, link.view));
    if (link.view === current && !(at.deeper && link.view === 'features')) {
      link.anchor.setAttribute(ARIA_CURRENT, 'page');
    } else {
      link.anchor.removeAttribute(ARIA_CURRENT);
    }
    showCount(link.count, link.view === 'settings' ? null : counts[link.view]);
  }
}

function showOpenFeature(deeper: HTMLElement, sub: { readonly title: string; readonly href: string } | null): void {
  deeper.toggleAttribute('hidden', sub === null);
  if (sub !== null) {
    deeper.setAttribute('href', sub.href);
    deeper.setAttribute(ARIA_CURRENT, 'page');
    deeper.querySelector(`.${LABEL_CLASS}`)?.replaceChildren(sub.title);
  }
}

/** The title of the feature whose page is open, as an indented entry under Features; null on any other page. */
function openFeature(state: State): { readonly title: string; readonly href: string; readonly current: boolean } | null {
  const { route } = state;
  if (route.name !== 'feature') {
    return null;
  }
  const summary = features.list.projectId === route.projectId ? features.list.data?.features.find((item) => item.id === route.feature) : undefined;
  const view: ProjectView | null = state.snapshot;
  const indexed = state.snapshot?.id === route.projectId ? view?.documentLoop?.features.find((item) => item.id === route.feature) : undefined;
  const known = summary ?? indexed;
  return { title: known === undefined ? route.feature : featureTitle(known), href: featurePath(route.projectId, route.feature), current: true };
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
  const top = TOP_ENTRIES.map(linkOf);
  const group = PROJECT_ENTRIES.map(linkOf);
  const settings = linkOf(SETTINGS);
  const links = [...top, ...group, settings];
  const caption = el('span', { class: 'nav-caption mono' });
  const deeper = el('a', { class: 'nav-link nav-sub', hidden: '' }, el('span', { class: LABEL_CLASS }));
  const [inbox, featuresLink] = top;
  const nav = el('nav', { class: 'shell-nav', 'aria-label': 'Project views' }, inbox?.anchor, featuresLink?.anchor, deeper, el('div', { class: 'nav-divider', role: 'separator' }), caption, ...group.map((link) => link.anchor), el('div', { class: 'nav-divider', role: 'separator' }), settings.anchor);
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
      const counts = navCounts(snapshot);
      const sub = openFeature(state);
      markLinks(links, { state, projectId, deeper: sub !== null }, counts);
      caption.textContent = `Project ${snapshot?.name ?? projectId}`;
      showOpenFeature(deeper, sub);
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
