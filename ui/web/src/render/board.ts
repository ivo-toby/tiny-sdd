import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { el } from '../dom.js';
import { taskPath } from '../routes.js';
import { boardOf, type BoardChip, type BoardColumn, type Column } from '../stage-model.js';

const NOTHING = 'nothing right now';

/** The caption's colour: amber where the operator is needed, green for done, quiet elsewhere. */
const CAPTION_TONE: Readonly<Record<Column, string>> = { go: 'turn', build: 'quiet', review: 'quiet', ok: 'turn', done: 'ok', later: 'quiet' };

/** A chip leads to the card of its task when the inbox has one, else to the task. */
function chipEl(projectId: string, chip: BoardChip, hasCard: boolean): HTMLLIElement {
  const link = el('a', { class: `chip chip-${chip.tone} mono`, href: hasCard ? `#card-${chip.taskId}` : taskPath(projectId, chip.taskId) }, chip.tone === 'live' && el('span', { class: 'pulse', 'aria-hidden': 'true' }), chip.taskId);
  if (hasCard) {
    link.addEventListener('click', (event) => {
      const card = document.getElementById(`card-${chip.taskId}`);
      if (card !== null) {
        event.preventDefault();
        card.scrollIntoView({ block: 'start' });
        card.focus();
      }
    });
  }
  return el('li', { class: 'board-item' }, link, chip.note === null ? null : el('span', { class: 'board-note' }, chip.note));
}

function columnEl(projectId: string, column: BoardColumn, cards: ReadonlySet<string>): HTMLElement {
  return el(
    'div',
    { class: `board-col board-${column.column}`, 'data-column': column.column },
    el('h2', { class: `board-cap mono cap-${CAPTION_TONE[column.column]}` }, column.label),
    column.chips.length === 0 ? el('p', { class: 'board-empty' }, NOTHING) : el('ul', { class: 'board-list' }, ...column.chips.map((chip) => chipEl(projectId, chip, cards.has(chip.taskId)))),
  );
}

/** Six columns, one per place a task can be; on a narrow screen they wrap two to a row. `cards` names the tasks that have a card in the inbox. */
export function boardNodes(snapshot: ProjectSnapshotData, cards: ReadonlySet<string>): Node[] {
  if (snapshot.tasks.length === 0) {
    return [el('p', { class: 'board-none' }, 'No parts yet.')];
  }
  return boardOf(snapshot).map((column) => columnEl(snapshot.id, column, cards));
}
