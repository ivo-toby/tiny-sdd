import type { FeatureInboxItem } from '../../../src/api/feature-contract.js';
import { el } from '../dom.js';
import { docTitle, inboxBadge } from '../features-model.js';
import { documentPath, viewPath } from '../routes.js';

const KIND_TITLE: Readonly<Record<FeatureInboxItem['kind'], string>> = {
  start: 'Write the next document',
  approve: 'A clean document waits for your approval',
  limit: 'A document reached the round limit',
  failed: 'A run on a document failed',
  stopped: 'A run on a document was stopped',
  register: 'The slices are approved: register the tasks',
  proposal: 'A proposed change waits for your decision',
};

/** One inbox card for a document of the document loop that waits for the operator; it opens the document, where the decision is taken. */
export function documentCard(projectId: string, item: FeatureInboxItem): HTMLLIElement {
  const href = item.doc === null ? viewPath(projectId, 'features') : documentPath(projectId, item.feature, item.doc);
  const open = item.doc === null ? 'Open the feature' : `Open the ${item.doc}`;
  return el(
    'li',
    { class: `card turn-item turn-document turn-document-${item.kind}`, 'data-feature': item.feature },
    el('div', { class: 'card-head' }, el('span', { class: 'badge mono' }, inboxBadge(item.kind)), el('h3', { class: 'turn-title' }, KIND_TITLE[item.kind])),
    el('p', { class: 'turn-subject' }, item.title ?? item.feature, item.doc === null ? null : ` · ${docTitle(item.doc).toLowerCase()}`),
    el('p', { class: 'turn-detail mono' }, item.text),
    el('div', { class: 'card-actions' }, el('a', { class: 'button', href }, open)),
  );
}
