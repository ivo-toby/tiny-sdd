import type { FeatureInboxItem } from '../../../src/api/feature-contract.js';
import type { InterviewView } from '../../../src/api/interview-contract.js';
import { headline } from '../interview-model.js';
import { documentText, interviewText } from '../document-card.js';
import { el } from '../dom.js';
import { featurePath, ideaPath, viewPath } from '../routes.js';
import { stepsEl } from './steps.js';

/** One inbox card for a document of the document loop that waits for the operator; it opens the document, where the decision is taken. */
export function documentCard(projectId: string, item: FeatureInboxItem): HTMLLIElement {
  const href = item.doc === null ? viewPath(projectId, 'features') : featurePath(projectId, item.feature, item.doc);
  const text = documentText(item);
  return el(
    'li',
    { class: `card turn-item task-card turn-document turn-document-${item.kind}`, 'data-feature': item.feature },
    el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, 'YOUR TURN'), el('h3', { class: 'turn-title' }, text.heading)),
    stepsEl(text.steps),
    el('div', { class: 'card-body' }, el('div', { class: 'card-left' }, el('section', { class: 'card-section' }, el('h4', { class: 'cap mono' }, 'What it is'), el('p', {}, text.what))), el('div', { class: 'card-right' }, el('section', { class: 'card-facts' }, el('h4', { class: 'cap mono' }, 'What follows'), el('p', { class: 'fact mono' }, text.follows)))),
    el('div', { class: 'card-actions' }, el('div', { class: 'card-buttons' }, el('a', { class: 'button turn-button action-button', href }, text.button))),
  );
}

/** One inbox card for an interview that asks a question: the question, what follows, and one button to the page where it is answered. */
export function interviewCardEl(projectId: string, interview: InterviewView): HTMLLIElement {
  const text = interviewText(interview, headline(interview.sentence));
  return el(
    'li',
    { class: 'card turn-item task-card turn-document turn-interview', 'data-interview': interview.id },
    el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, 'YOUR TURN'), el('h3', { class: 'turn-title' }, text.heading)),
    stepsEl(text.steps),
    el('div', { class: 'card-body' }, el('div', { class: 'card-left' }, el('section', { class: 'card-section' }, el('h4', { class: 'cap mono' }, 'The question'), el('p', { class: 'interview-question' }, text.what))), el('div', { class: 'card-right' }, el('section', { class: 'card-facts' }, el('h4', { class: 'cap mono' }, 'What follows'), el('p', { class: 'fact mono' }, text.follows)))),
    el('div', { class: 'card-actions' }, el('div', { class: 'card-buttons' }, el('a', { class: 'button turn-button action-button', href: ideaPath(projectId, interview.id) }, text.button))),
  );
}
