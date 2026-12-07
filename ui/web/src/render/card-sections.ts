import { runPlanOf } from './card-run.js';
import { lineText, type FactLine, type OutcomeLine } from '../facts-model.js';
import { el } from '../dom.js';
import { renderMarkdown } from '../markdown/dom.js';
import type { Section } from '../card-spec.js';

const SECTION = 'card-section';
const MARKS: Readonly<Record<OutcomeLine['tone'], string>> = { ok: '✓', bad: '✗', plain: '·' };

const TONE_PREFIX: Readonly<Record<OutcomeLine['tone'], string>> = { ok: 'Good: ', bad: 'Problem: ', plain: '' };

function outcomeItem(line: OutcomeLine): HTMLLIElement {
  const sizeNodes =
    line.size === undefined
      ? []
      : [', ', el('span', { class: 'mono size-add' }, `+${String(line.size.added)}`), ' ', el('span', { class: 'mono size-del' }, `−${String(line.size.removed)}`), line.rest ?? ''];
  return el('li', { class: `out out-${line.tone}`, 'aria-label': `${TONE_PREFIX[line.tone]}${lineText(line)}` }, el('span', { class: 'out-mark', 'aria-hidden': 'true' }, MARKS[line.tone]), ' ', line.text, ...sizeNodes);
}

/** One section of the left side of a card: a caption and the text under it. */
export function sectionEl(projectId: string, cardKey: string, section: Section): HTMLElement {
  const caption = el('h4', { class: 'cap mono' }, section.title);
  switch (section.kind) {
    case 'markdown':
      return el('section', { class: SECTION }, caption, el('div', { class: 'plain-md' }, renderMarkdown(section.markdown)), section.caption === null ? null : el('p', { class: 'muted small-note' }, section.caption));
    case 'text':
      return el('section', { class: SECTION }, caption, el('p', { class: 'muted' }, section.text));
    case 'outcome':
      return el('section', { class: SECTION }, caption, el('ul', { class: 'plain outcome' }, ...section.lines.map(outcomeItem)), section.verify === null ? null : runPlanOf({ projectId, cardKey }, section.verify, 'quiet'));
  }
}

function factEl(line: FactLine): HTMLElement {
  return el('p', { class: 'fact' }, ...line.map((segment) => (segment.strong === true ? el('span', { class: 'fact-name' }, segment.text) : segment.text)));
}

/** What happens next, as arrows: the real worker, reviewer and what follows. */
export function factsEl(title: string, lines: readonly FactLine[]): HTMLElement {
  return el('section', { class: 'card-facts' }, el('h4', { class: 'cap mono' }, title), el('div', { class: 'facts mono' }, ...lines.map(factEl)));
}
