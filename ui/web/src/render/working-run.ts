import { el } from '../dom.js';
import { openRunStream, type RunStream } from '../run-stream.js';
import { rowOf, type EventRow } from '../run-rows.js';
import type { RunEvent } from '../../../src/api/contract.js';
import { rowEl } from './run-row.js';

/** The newest rows the box keeps; older ones are dropped, the full run has them all. */
export const EMBEDDED_ROWS = 400;

export interface RunWatch {
  readonly root: HTMLElement;
  close(): void;
}

function statusFor(state: 'live' | 'reconnecting', rows: number): string | null {
  if (state === 'reconnecting') {
    return 'Reconnecting…';
  }
  return rows === 0 ? 'The worker has not written anything yet.' : null;
}

/**
 * The transcript of one run inside a box of a card: its own stream, its own rows, no connection to the Runs page.
 * It reports the newest row to `onRow`, and closes its stream when the run is over or `close` is called.
 */
export function openRunWatch(projectId: string, runId: string, onRow: (row: EventRow) => void): RunWatch {
  const status = el('p', { class: 'quiet working-run-state', 'aria-live': 'polite' }, 'Connecting to the worker…');
  const list = el('ol', { class: 'run-list working-run-list', 'aria-label': 'Events of the run' });
  const root = el('div', { class: 'working-run' }, status, list);
  let last = -1;
  const say = (text: string | null): void => {
    status.hidden = text === null;
    status.textContent = text ?? '';
  };
  const add = (event: RunEvent): void => {
    const row = event.index > last ? rowOf(event) : null;
    last = Math.max(last, event.index);
    if (row !== null) {
      list.append(rowEl(row));
      while (list.childElementCount > EMBEDDED_ROWS && list.firstElementChild !== null) {
        list.firstElementChild.remove();
      }
      say(null);
      onRow(row);
    }
  };
  const stream: RunStream = openRunStream(projectId, runId, 0, {
    onEvent: add,
    onComplete: () => {
      say('The worker is done.');
    },
    onGone: () => {
      say('The run is not there any more.');
    },
    onProblem: () => {
      say('The transcript cannot be read right now.');
    },
    onState: (state) => {
      say(statusFor(state, list.childElementCount));
    },
    onClosed: () => {
      say('The connection to the run is closed. Open the full run to see it.');
    },
  });
  return {
    root,
    close() {
      stream.close();
    },
  };
}
