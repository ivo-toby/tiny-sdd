import { el, mono } from '../dom.js';

interface Problem {
  readonly code: string;
  readonly message: string;
}

const GENERIC = 'This step failed, and what the program printed is not a plain sentence. It is under "Technical details".';
const LIMIT = 400;
const MIN_SENTENCE = 12;
/** Signs that a first line is not a sentence: a trace, a path of the machine, a dump. */
const RAW_LINE = /\bat\s+\S+\s*\(|\bstderr\b|node:|\.mjs\b|\.js:\d|\bexit \d|JSON envelope|^\s*[/{[]|\/home\/|Error:/u;
/** Signs of a stack trace, a dump of stderr or a path of the machine. */
const RAW = /\bat\s+\S+\s*\(|\bstderr\b|node:|\.mjs\b|\.js:\d|\bexit \d|JSON envelope|\n/u;

/** Failures the page knows: what a model's command line printed, said as what is wrong and what to do. */
const KNOWN: readonly (readonly [RegExp, (found: RegExpExecArray) => string])[] = [
  [/No API key found for ([\w-]+(?:\.[\w-]+)*)/u, (found) => `The model could not start: it got no API key for the provider "${found[1] ?? ''}". Start the daemon with that key, then try again.`],
];

function knownSentence(text: string): string | null {
  for (const [pattern, say] of KNOWN) {
    const found = pattern.exec(text);
    if (found !== null) {
      return say(found);
    }
  }
  return null;
}

/** What a command printed often starts with one plain line and goes on with paths and hints; that line is the answer. */
function firstLine(text: string): string | null {
  const first = text.split('\n')[0]?.trim() ?? '';
  const sentence = first !== text && first.length >= MIN_SENTENCE && first.length <= LIMIT && !RAW_LINE.test(first);
  return sentence ? first : null;
}

/** The sentence a person can read: a failure the page knows, the message when it is one short plain line, else a generic sentence. */
export function plainSentence(message: string): string {
  const text = message.trim();
  const found = knownSentence(text) ?? firstLine(text);
  if (found !== null) {
    return found;
  }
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
