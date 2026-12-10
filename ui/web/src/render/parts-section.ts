import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { pruneCards } from '../card-state.js';
import { readChanges } from '../card-list.js';
import { el } from '../dom.js';
import { scopedView } from '../feature-parts.js';
import { Region } from '../region.js';
import { boardOf } from '../stage-model.js';
import { boardNodes } from './board.js';
import { createPartsList } from './parts-list.js';

export interface PartsSection {
  readonly root: HTMLElement;
  update(snapshot: ProjectSnapshotData, feature: string | null): void;
  /** The page of the parts is left or hidden: every stream of a working part is closed. */
  leave(): void;
}

/** The board of the parts of one feature and, under it, the list of the parts that are not done: step 5 of a feature, and the page of what has no feature. */
export function createPartsSection(): PartsSection {
  const board = new Region(el('section', { class: 'board', 'aria-label': 'Where the parts are' }));
  const list = createPartsList();
  const root = el('div', { class: 'parts-section' }, board.root, list.root);
  return {
    root,
    update(snapshot, feature) {
      pruneCards(snapshot.id, snapshot);
      readChanges(snapshot);
      const scoped = scopedView(snapshot, feature);
      const listed = list.update(snapshot, feature);
      board.set([boardOf(scoped), [...listed], feature], () => boardNodes(scoped, listed));
    },
    leave() {
      list.leave();
    },
  };
}
