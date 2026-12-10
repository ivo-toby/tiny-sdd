import { el } from '../dom.js';
import { runPath, taskPath } from '../routes.js';
import { sinceText, type Watch, type WorkingPart } from '../working-model.js';
import { followBox } from './box-follow.js';
import { openTranscript, type Transcript } from './working-watch.js';

const SINCE_TICK_MS = 15_000;

export interface WorkingCard {
  readonly root: HTMLLIElement;
  update(part: WorkingPart, heading: string): void;
  /** Ends the stream and the clock. */
  close(): void;
}

function watchKey(watch: Watch | null): string {
  if (watch === null) {
    return 'none';
  }
  return watch.kind === 'run' ? watch.runId : `round-${String(watch.round)}`;
}

function fullLink(projectId: string, taskId: string, watch: Watch): HTMLAnchorElement {
  return el('a', { class: 'working-full', href: watch.kind === 'run' ? runPath(projectId, watch.runId) : taskPath(projectId, taskId) }, 'Open the full run');
}

interface Frame {
  readonly root: HTMLLIElement;
  readonly title: HTMLElement;
  readonly sentence: HTMLElement;
  readonly clock: HTMLElement;
  readonly now: HTMLElement;
  readonly details: HTMLDetailsElement;
  readonly box: HTMLElement;
  readonly foot: HTMLElement;
}

/** The same frame as the cards of the parts that wait for the operator, with the working line, the "now" line and the closed disclosure. */
function frameOf(part: WorkingPart, heading: string): Frame {
  const title = el('h3', { class: 'turn-title' }, heading);
  const sentence = el('strong', {}, part.sentence);
  const clock = el('span', { class: 'mono muted working-clock' });
  const now = el('p', { class: 'muted working-now', 'aria-live': 'off' });
  const box = el('div', { class: 'working-box' });
  const details = el('details', { class: 'working-watch' }, el('summary', {}, 'Watch it work'), box);
  const foot = el('div', { class: 'working-foot' });
  const root = el(
    'li',
    { class: 'card turn-item task-card working-card', id: `card-${part.taskId}`, tabindex: '-1', 'data-task': part.taskId, 'data-working': part.kind },
    el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, 'WORKING'), title, el('code', { class: 'task-id mono' }, part.taskId)),
    el('p', { class: 'working-line', role: 'status' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), sentence, ' ', clock),
    now,
    details,
    foot,
  );
  followBox(box);
  return { root, title, sentence, clock, now, details, box, foot };
}

/** Points the box of the frame at the transcript of `part`, closing the one before; the disclosure keeps being open or closed. */
function attach(frame: Frame, projectId: string, part: WorkingPart, before: Transcript | null): Transcript | null {
  before?.close();
  frame.box.replaceChildren();
  frame.now.replaceChildren();
  frame.details.toggleAttribute('hidden', part.watch === null);
  frame.foot.replaceChildren(...(part.watch === null ? [] : [fullLink(projectId, part.taskId, part.watch)]));
  if (part.watch === null) {
    return null;
  }
  const transcript = openTranscript(projectId, part.taskId, part.watch, (text) => {
    frame.now.replaceChildren(text ?? '');
  });
  frame.box.append(transcript.root);
  return transcript;
}

/**
 * The card of a part a model works on. The node and its stream live as long as the part works, so a redraw of the list
 * neither closes the disclosure nor loses the transcript. A new run or round of the same part gets a fresh transcript in the same card.
 */
export function createWorkingCard(projectId: string, first: WorkingPart, heading: string): WorkingCard {
  const frame = frameOf(first, heading);
  let current = first;
  let transcript: Transcript | null = null;
  let shown = '';
  const drawClock = (): void => {
    frame.clock.textContent = sinceText(current.since, Date.now()) ?? '';
  };
  const timer = window.setInterval(drawClock, SINCE_TICK_MS);
  const update = (part: WorkingPart, next: string): void => {
    current = part;
    frame.title.textContent = next;
    frame.sentence.textContent = part.sentence;
    frame.root.setAttribute('data-working', part.kind);
    drawClock();
    if (watchKey(part.watch) !== shown) {
      shown = watchKey(part.watch);
      transcript = attach(frame, projectId, part, transcript);
    }
  };
  update(first, heading);
  return {
    root: frame.root,
    update,
    close() {
      window.clearInterval(timer);
      transcript?.close();
    },
  };
}
