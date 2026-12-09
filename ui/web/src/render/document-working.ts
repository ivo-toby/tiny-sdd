import type { DocumentView } from '../../../src/api/feature-contract.js';
import { el } from '../dom.js';

const TICK_MS = 1000;
const SECONDS_PER_MINUTE = 60;
const WHAT: Readonly<Record<DocumentView['doc'], string>> = { brief: 'the brief', design: 'the design', slices: 'the plan of parts' };

/** "40 s" or "3 min 05 s" since `since`; an unreadable time gives an empty text. */
export function elapsedText(since: string, now: number): string {
  const start = Date.parse(since);
  if (Number.isNaN(start)) {
    return '';
  }
  const seconds = Math.max(0, Math.floor((now - start) / TICK_MS));
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = seconds % SECONDS_PER_MINUTE;
  return minutes === 0 ? `${String(rest)} s` : `${String(minutes)} min ${String(rest).padStart(2, '0')} s`;
}

/** Who works on the text now, in one sentence, or null when nobody does. */
export function workingSentence(view: { readonly doc: DocumentView['doc']; readonly loop: { readonly state: string } | null; readonly files: readonly unknown[] }): string | null {
  const state = view.loop?.state;
  if (state === 'reviewing') {
    return `The reviewer is checking ${WHAT[view.doc]}.`;
  }
  if (state !== 'writing') {
    return null;
  }
  return view.files.length === 0 ? `The writer is writing ${WHAT[view.doc]}.` : `The writer is rewriting ${WHAT[view.doc]}.`;
}

let ticking = false;

/** One clock for every counter on the page: a counter that left the page costs nothing. */
function tick(): void {
  if (ticking) {
    return;
  }
  ticking = true;
  window.setInterval(() => {
    for (const node of document.querySelectorAll<HTMLElement>('[data-since]')) {
      node.textContent = elapsedText(node.dataset['since'] ?? '', Date.now());
    }
  }, TICK_MS);
}

const LIMIT: Readonly<Record<string, string>> = {
  writing: 'The writer reads the project before it writes, so this can take ten minutes or more. It is stopped by itself after 30 minutes.',
  reviewing: 'The reviewer reads the text and the project. This usually takes a few minutes.',
};

export interface WorkingParts {
  /** The live view of the model at work, or null. */
  readonly live: Node | null;
  /** The Stop button, or null when stopping is not possible. */
  readonly stop: Node | null;
}

/** A band that moves while a model works, with who works, for how long, what it does now, and a way to stop it. */
export function workingNode(view: DocumentView, parts: WorkingParts): Node | null {
  const sentence = workingSentence(view);
  const round = view.loop?.rounds.at(-1);
  if (sentence === null || view.loop === null || round === undefined) {
    return null;
  }
  tick();
  const since = view.loop.state === 'reviewing' ? view.loop.updatedAt : round.startedAt;
  const clock = el('span', { class: 'mono doc-working-clock', 'data-since': since }, elapsedText(since, Date.now()));
  return el(
    'section',
    { class: 'card doc-working', role: 'status', 'aria-label': 'A model is working' },
    el('div', { class: 'doc-working-bar', 'aria-hidden': 'true' }),
    el('div', { class: 'doc-working-head' }, el('p', { class: 'doc-working-line' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), el('strong', {}, sentence), ' ', clock), parts.stop),
    el('p', { class: 'muted doc-working-help' }, `Round ${String(round.n)}. ${LIMIT[view.loop.state] ?? ''} The page updates by itself; you can leave it and come back.`),
    parts.live === null ? null : el('details', { class: 'doc-working-watch', open: '' }, el('summary', {}, 'What it is doing'), parts.live),
  );
}
