import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { actionState } from '../action-state.js';
import type { CardSpec } from '../card-spec.js';
import { cards, pruneCards } from '../card-state.js';
import { readChanges, specsOf } from '../card-list.js';
import { el } from '../dom.js';
import { scopedView } from '../feature-parts.js';
import { Region } from '../region.js';
import { boardOf } from '../stage-model.js';
import { boardNodes } from './board.js';
import { taskCardEl } from './task-card.js';

export function cardListEl(projectId: string, specs: readonly CardSpec[]): HTMLElement {
  return el('ul', { class: 'turn-list' }, ...specs.map((spec) => taskCardEl(projectId, spec)));
}

export interface PartsSection {
  readonly root: HTMLElement;
  update(snapshot: ProjectSnapshotData, feature: string | null): void;
}

/** The board of the parts of one feature and the cards of those that wait for the operator: step 5 of a feature, and the page of what has no feature. */
export function createPartsSection(): PartsSection {
  const board = new Region(el('section', { class: 'board', 'aria-label': 'Where the parts are' }));
  const turn = new Region(el('div', { class: 'turn', 'aria-live': 'polite' }));
  const root = el('div', { class: 'parts-section' }, board.root, turn.root);
  return {
    root,
    update(snapshot, feature) {
      pruneCards(snapshot.id, snapshot);
      readChanges(snapshot);
      const scoped = scopedView(snapshot, feature);
      const specs = specsOf(snapshot, feature);
      const withCard = new Set(specs.flatMap((spec) => (spec.taskId === null ? [] : [spec.taskId])));
      board.set([boardOf(scoped), [...withCard], feature], () => boardNodes(scoped, withCard));
      turn.set([specs, actionState.version, [...cards.parked], feature], () => (specs.length === 0 ? [el('p', { class: 'quiet' }, 'Nothing waits for you here.')] : [cardListEl(snapshot.id, specs)]));
    },
  };
}
