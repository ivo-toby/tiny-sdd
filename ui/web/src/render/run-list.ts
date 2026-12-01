import { el, mono, muted, pillEl } from '../dom.js';
import { plural } from '../format.js';
import {
  FILTERS,
  growWindow,
  ROW_CAP,
  ROW_MAX,
  widerCap,
  windowFor,
  type EventRow,
  type FilterGroup,
  type RowWindow,
} from '../run-rows.js';
import type { RunState } from '../store.js';
import { bindFollow } from './run-follow.js';

export interface RunList {
  /** Filters, the "earlier" control, the list and the empty note. */
  readonly root: HTMLElement;
  readonly jump: HTMLButtonElement;
  /** Shows the rows of the run; `key` changes when another run is open. */
  update(run: RunState, hideEmpty: boolean): void;
}

function lineOf(row: EventRow): HTMLElement {
  const summaryClass = row.tone === 'tool' || row.tone === 'check' ? 'ev-summary mono' : 'ev-summary';
  const detail = row.detail === null ? null : mono(row.detail, 'ev-detail muted');
  return el('div', { class: 'ev-line' }, el('span', { class: summaryClass }, row.summary), detail, row.pill === null ? null : pillEl(row.pill));
}

/** One row; every string of the event is set as text. */
function rowEl(row: EventRow): HTMLLIElement {
  const line = lineOf(row);
  const body = el('div', { class: 'ev-body' }, line);
  if (row.full !== null) {
    const full = el('pre', { class: 'ev-full' }, row.full);
    full.hidden = true;
    const toggle = el('button', { type: 'button', class: 'ev-more', 'aria-expanded': 'false' }, 'Show more');
    toggle.addEventListener('click', () => {
      const open = full.hidden === true;
      full.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Show less' : 'Show more';
    });
    line.append(toggle);
    body.append(full);
  }
  const group = row.group === null ? {} : { 'data-group': row.group };
  return el('li', { class: `ev ev-${row.tone}`, ...group }, el('span', { class: 'ev-time mono muted' }, row.time ?? ''), el('span', { class: 'ev-kind' }, row.label), body);
}

function filterBar(list: HTMLElement): HTMLElement {
  const hidden = new Set<FilterGroup>();
  const toggles = FILTERS.map(({ group, label }) => {
    const button = el('button', { type: 'button', class: 'toggle', 'aria-pressed': 'true' }, label);
    button.addEventListener('click', () => {
      if (!hidden.delete(group)) {
        hidden.add(group);
      }
      button.setAttribute('aria-pressed', String(!hidden.has(group)));
      list.setAttribute('data-hide', [...hidden].join(' '));
    });
    return button;
  });
  return el('div', { class: 'run-filters', role: 'group', 'aria-label': 'Show' }, ...toggles);
}

interface View {
  key: string | null;
  window: RowWindow;
  cap: number;
}

/** Appends the new rows, drops the oldest past the cap, and returns the new window and how many rows were added. */
function syncRows(list: HTMLElement, view: View, run: RunState): { window: RowWindow; added: number } {
  const total = run.dropped + run.rows.length;
  const next = growWindow({ start: Math.max(view.window.start, run.dropped), end: view.window.end }, total, view.cap);
  const from = Math.max(view.window.end, next.start);
  for (let position = view.window.start; position < next.start && list.firstElementChild !== null; position += 1) {
    list.firstElementChild.remove();
  }
  list.append(...run.rows.slice(from - run.dropped).map(rowEl));
  return { window: next, added: Math.max(0, total - from) };
}

/** The list keeps the newest rows in the document; older ones wait behind "Show earlier events". */
export function createRunList(): RunList {
  const list = el('ol', { class: 'run-list', 'aria-label': 'Events of the run' });
  const earlier = el('div', { class: 'run-earlier' });
  const empty = el('p', { class: 'quiet run-empty' });
  const root = el('div', { class: 'run-body' }, filterBar(list), earlier, list, empty);
  const follow = bindFollow(root, () => list.childElementCount);
  const view: View = { key: null, window: { start: 0, end: 0 }, cap: ROW_CAP };

  const renderEarlier = (run: RunState): void => {
    const hiddenRows = view.window.start;
    if (hiddenRows === 0) {
      earlier.replaceChildren();
    } else if (view.cap < ROW_MAX && view.window.start > run.dropped) {
      const button = el('button', { type: 'button', class: 'button small' }, `Show earlier events (${plural(hiddenRows, 'row')} hidden)`);
      button.addEventListener('click', () => {
        view.cap = widerCap(view.cap);
        const total = run.dropped + run.rows.length;
        const start = Math.max(windowFor(total, view.cap).start, run.dropped);
        view.window = { start, end: total };
        list.replaceChildren(...run.rows.slice(start - run.dropped).map(rowEl));
        renderEarlier(run);
      });
      earlier.replaceChildren(button);
    } else {
      earlier.replaceChildren(muted(`${plural(hiddenRows, 'earlier row')} not shown. Print them all with tinysdd worker events --run RUN_ID.`));
    }
  };

  return {
    root,
    jump: follow.jump,
    update(run, hideEmpty) {
      if (view.key !== run.key) {
        Object.assign(view, { key: run.key, window: { start: 0, end: 0 }, cap: ROW_CAP });
        follow.reset();
        list.replaceChildren();
      }
      const synced = syncRows(list, view, run);
      view.window = synced.window;
      renderEarlier(run);
      empty.hidden = run.rows.length > 0 || hideEmpty;
      empty.textContent = run.stream === 'complete' ? 'This run wrote no events.' : 'Waiting for the first output of the worker.';
      follow.apply(synced.added, run.rows.length);
    },
  };
}
