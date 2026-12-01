import type { ConversationSummary } from '../../../src/api/conversation-contract.js';
import { startConversation } from '../conversation-controller.js';
import { conversations, type ConversationList } from '../conversation-store.js';
import { el, mono, muted } from '../dom.js';
import { formatTimestamp } from '../format.js';
import { Region } from '../region.js';
import { conversationPath } from '../routes.js';
import type { State } from '../store.js';

export interface ConversationsSection {
  readonly root: HTMLElement;
  update(state: State): void;
}

function rowEl(projectId: string, conversation: ConversationSummary): HTMLLIElement {
  const badge = conversation.working
    ? el('span', { class: 'pill pill-running' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), 'working')
    : conversation.running && el('span', { class: 'pill pill-muted' }, 'agent running');
  return el(
    'li',
    { class: 'conv-row' },
    el('a', { class: 'conv-link', href: conversationPath(projectId, conversation.id), 'data-key': conversation.id }, conversation.title),
    el('span', { class: 'conv-meta' }, badge, muted(formatTimestamp(conversation.lastActivityAt))),
  );
}

function listNodes(list: ConversationList, projectId: string): Node[] {
  const nodes: Node[] = [];
  if (list.error !== null) {
    nodes.push(el('p', { class: 'file-error', role: 'alert' }, `${list.error.message} `, mono(list.error.code, 'muted')));
  }
  if (list.conversations === null) {
    nodes.push(el('p', { class: 'muted' }, 'Loading conversations…'));
  } else if (list.conversations.length === 0) {
    nodes.push(el('p', { class: 'quiet' }, 'No conversations yet.'));
  } else {
    nodes.push(el('ul', { class: 'conv-list' }, ...list.conversations.map((conversation) => rowEl(projectId, conversation))));
  }
  return nodes;
}

/** The "Conversations" block of the project overview: start one, or go back to one. */
export function createConversationsSection(): ConversationsSection {
  const button = el('button', { type: 'button', class: 'button' }, 'New conversation');
  const body = new Region(el('div', { class: 'conv-body', 'aria-live': 'polite' }));
  let projectId = '';
  button.addEventListener('click', () => {
    void startConversation(projectId);
  });
  const root = el(
    'section',
    { class: 'block conv-section', 'aria-labelledby': 'conv-title-h' },
    el('h2', { id: 'conv-title-h', class: 'block-title' }, 'Conversations'),
    el('p', { class: 'muted conv-intro' }, 'Talk an idea through with the controlling agent. It runs on this machine with your permissions and can run shell commands.'),
    el('p', {}, button),
    body.root,
  );
  return {
    root,
    update(state) {
      const { route } = state;
      if (route.name !== 'project' && route.name !== 'task') {
        return;
      }
      projectId = route.projectId;
      const { list } = conversations;
      button.disabled = list.creating;
      body.set([list.projectId, list.conversations, list.error], () => listNodes(list, route.projectId));
    },
  };
}
