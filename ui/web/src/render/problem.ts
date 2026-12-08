import { el, mono } from '../dom.js';

interface Problem {
  readonly code: string;
  readonly message: string;
}

const GENERIC = 'Something went wrong, and the answer cannot be put in plain words.';
const LIMIT = 400;
/** Signs of a stack trace, a dump of stderr or a path of the machine. */
const RAW = /\bat\s+\S+\s*\(|\bstderr\b|node:|\.mjs\b|\.js:\d|\bexit \d|JSON envelope|\n/u;

/** The sentence a person can read: the message when it is one short plain line, else a generic sentence. */
export function plainSentence(message: string): string {
  const text = message.trim();
  return text === '' || text.length > LIMIT || RAW.test(text) ? GENERIC : text;
}

/** An error as one plain sentence with its code; whatever the CLI really printed stays behind a "Technical details" disclosure. */
export function problemNode(failure: Problem, alert = false): HTMLElement {
  const sentence = plainSentence(failure.message);
  const raw = failure.message.trim();
  return el(
    'div',
    alert ? { class: 'problem', role: 'alert' } : { class: 'problem' },
    el('p', { class: 'file-error' }, `${sentence} `, mono(failure.code, 'muted')),
    sentence === raw || raw === '' ? null : el('details', { class: 'problem-details' }, el('summary', {}, 'Technical details'), el('pre', { class: 'problem-raw mono' }, raw)),
  );
}
