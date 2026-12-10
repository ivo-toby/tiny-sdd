import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { actionState } from '../action-state.js';
import { cards } from '../card-state.js';
import { specsOf } from '../card-list.js';
import { el, replaceKeepingFocus } from '../dom.js';
import { scopedView } from '../feature-parts.js';
import { listEntries, type ListEntry } from '../parts-list-model.js';
import { taskCardEl } from './task-card.js';
import { createWorkingCard, type WorkingCard } from './working-card.js';

export interface PartsList {
  readonly root: HTMLElement;
  /** Draws the list; returns the ids of the parts that have a place in it, which the board's chips lead to. */
  update(snapshot: ProjectSnapshotData, feature: string | null): ReadonlySet<string>;
  /** Closes every stream of a working card: the page was left. */
  leave(): void;
}

function waitingEl(entry: Extract<ListEntry, { kind: 'waiting' }>): HTMLLIElement {
  return el('li', { class: 'turn-item wait-row', id: `card-${entry.id}`, tabindex: '-1', 'data-task': entry.id }, el('span', { class: 'wait-title' }, entry.heading), ' ', el('code', { class: 'task-id mono' }, entry.id), el('span', { class: 'muted wait-note' }, ` Waits: ${entry.note}`));
}

function staticNode(projectId: string, entry: ListEntry): HTMLLIElement | null {
  if (entry.kind === 'card') {
    return taskCardEl(projectId, entry.spec);
  }
  return entry.kind === 'waiting' ? waitingEl(entry) : null;
}

/** The scroll positions of the transcript boxes, which a node loses when it is taken out of the document and put back. */
function boxPositions(list: HTMLElement): Map<Element, number> {
  return new Map([...list.querySelectorAll('.working-box')].map((box) => [box, box.scrollTop]));
}

function taskIdsOf(entry: ListEntry): string[] {
  if (entry.kind !== 'card') {
    return [entry.id];
  }
  return entry.spec.taskId === null ? [] : [entry.spec.taskId];
}

function placedIds(entries: readonly ListEntry[]): Set<string> {
  return new Set(entries.flatMap((entry) => taskIdsOf(entry)));
}

/** Puts the nodes in the list when they differ from what is there; the transcript boxes keep their scroll position. */
function showNodes(list: HTMLElement, nodes: readonly Node[]): void {
  const current = [...list.children];
  if (current.length === nodes.length && current.every((node, index) => node === nodes[index])) {
    return;
  }
  const positions = boxPositions(list);
  replaceKeepingFocus(list, ...nodes);
  positions.forEach((top, box) => {
    box.scrollTo({ top });
  });
}

/** The working cards of the entries, kept from the last draw and updated; the cards of parts that stopped working are closed. */
function syncWorking(working: Map<string, WorkingCard>, projectId: string, entries: readonly ListEntry[]): Map<string, Node> {
  const wanted = new Map<string, Extract<ListEntry, { kind: 'working' }>>();
  for (const entry of entries) {
    if (entry.kind === 'working') {
      wanted.set(`${projectId}/${entry.id}`, entry);
    }
  }
  for (const [id, card] of working) {
    if (!wanted.has(id)) {
      card.close();
      working.delete(id);
    }
  }
  const nodes = new Map<string, Node>();
  for (const [id, entry] of wanted) {
    const card = working.get(id) ?? createWorkingCard(projectId, entry.part, entry.heading);
    card.update(entry.part, entry.heading);
    working.set(id, card);
    nodes.set(entry.id, card.root);
  }
  return nodes;
}

function buildStatics(projectId: string, entries: readonly ListEntry[]): Map<string, Node> {
  return new Map(entries.flatMap((entry) => {
    const node = staticNode(projectId, entry);
    return node === null ? [] : [[entry.id, node] as const];
  }));
}

/**
 * The list under the board: every part that is not done, in the order the parts run (see `listEntries`). Cards and waiting lines are
 * built again when what they show changes; the working cards are kept and updated in place, so the open "Watch it work" and its
 * transcript survive a redraw.
 */
export function createPartsList(): PartsList {
  const list = el('ul', { class: 'turn-list' });
  const none = el('p', { class: 'quiet' }, 'Nothing waits for you here.');
  const root = el('div', { class: 'turn', 'aria-live': 'polite' }, none);
  const working = new Map<string, WorkingCard>();
  let statics = new Map<string, Node>();
  let last: string | undefined;
  return {
    root,
    update(snapshot, feature) {
      const entries = listEntries(scopedView(snapshot, feature), specsOf(snapshot, feature));
      const key = JSON.stringify([snapshot.id, entries.filter((entry) => entry.kind !== 'working'), actionState.version, [...cards.parked], feature]);
      if (key !== last) {
        last = key;
        statics = buildStatics(snapshot.id, entries);
      }
      const live = syncWorking(working, snapshot.id, entries);
      showNodes(list, entries.map((entry) => live.get(entry.id) ?? statics.get(entry.id) ?? el('li')));
      root.replaceChildren(...(entries.length === 0 ? [none] : [list]));
      return placedIds(entries);
    },
    leave() {
      working.forEach((card) => {
        card.close();
      });
      working.clear();
      last = undefined;
    },
  };
}
