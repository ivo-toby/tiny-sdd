import type { DocumentView as Document } from '../../../src/api/feature-contract.js';
import { addThread } from '../features-controller.js';
import { setDraft } from '../features-store.js';
import { el } from '../dom.js';
import { featureButton, textField } from './feature-ui.js';

interface Point {
  readonly text: string;
  readonly file: string;
}

/** The points the interviewer left unsettled that still stand in the text of the brief, word for word: only those can be answered as a remark on a quote. */
function pointsOf(view: Document): Point[] {
  const open = view.interview?.end?.open ?? [];
  return open.flatMap((text) => {
    const file = view.files.find((candidate) => candidate.error === null && candidate.text.includes(text));
    return file === undefined ? [] : [{ text, file: file.path }];
  });
}

function pointEl(point: Point, key: string): HTMLElement {
  const draft = `open:${key}:${point.text}`;
  const field = textField(draft, 'textarea', { 'aria-label': `Your answer to: ${point.text}`, placeholder: 'Your answer', rows: '2' });
  const send = featureButton({ label: 'Answer', busy: 'comment', primary: true }, () => {
    if (field.value.trim() !== '') {
      void addThread(point.file, point.text, field.value).then((sent) => {
        if (sent) {
          setDraft(draft, '');
        }
      });
    }
  });
  return el('div', { class: 'open-point', 'data-open': 'point' }, el('p', { class: 'open-question' }, point.text), field, el('div', { class: 'feature-buttons' }, send));
}

/** "Still open": what the interview left unsettled and the text still names, each with a field for the answer, which goes to the writer as a remark. */
export function stillOpenNodes(view: Document, key: string): Node[] {
  if (view.doc !== 'brief' || view.state === 'approved') {
    return [];
  }
  const points = pointsOf(view);
  return points.length === 0 ? [] : [el('section', { class: 'card doc-open', 'aria-label': 'Still open' }, el('h2', { class: 'section-label mono' }, `STILL OPEN · ${String(points.length)}`), ...points.map((point) => pointEl(point, key)))];
}
