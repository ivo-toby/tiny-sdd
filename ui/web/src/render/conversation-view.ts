import type { ConversationItem } from '../../../src/api/conversation-contract.js';
import { removeConversation, sendMessage, stopTurn } from '../conversation-controller.js';
import { conversations, type ConversationStream, type OpenConversation } from '../conversation-store.js';
import { el, mono } from '../dom.js';
import { Region } from '../region.js';
import { conversationHome } from '../routes.js';
import type { State } from '../store.js';
import { itemNode, patchItem } from './conversation-rows.js';

export interface ConversationView {
  readonly root: HTMLElement;
  update(state: State): void;
}

const NEAR_BOTTOM_PX = 120;
const STREAM_TONE: Readonly<Record<ConversationStream, string>> = { connecting: 'pill-muted', live: 'pill-ok', reconnecting: 'pill-muted', offline: 'pill-blocked' };
const CONFIRM_MS = 4000;
const STREAM_TEXT: Readonly<Record<ConversationStream, string>> = { connecting: 'Connecting…', live: 'Connected', reconnecting: 'Reconnecting…', offline: 'Disconnected' };

interface Known {
  readonly item: ConversationItem;
  readonly node: HTMLElement;
}

function stateNodes(open: OpenConversation): Node[] {
  const working = open.working ? el('span', { class: 'pill pill-running' }, el('span', { class: 'pulse', 'aria-hidden': 'true' }), 'Agent is working') : el('span', { class: 'pill pill-muted' }, 'Agent is idle');
  return [working, el('span', { class: `pill ${STREAM_TONE[open.stream]}` }, STREAM_TEXT[open.stream])];
}

function problemNodes(open: OpenConversation, projectId: string): Node[] {
  const nodes: Node[] = [];
  if (open.loadError !== null) {
    nodes.push(el('div', { class: 'panel' }, el('p', { class: 'file-error' }, `${open.loadError.message} `, mono(open.loadError.code, 'muted')), el('p', {}, el('a', { href: conversationHome(projectId, null) }, 'Back to the conversations'))));
  }
  const history = open.data?.historyError ?? null;
  if (history !== null) {
    nodes.push(el('div', { class: 'run-notice run-notice-bad', role: 'status' }, `The earlier messages could not be loaded: ${history.message} `, mono(history.code, 'muted')));
  }
  return nodes;
}

function actionNodes(open: OpenConversation): Node[] {
  const error = open.actionError;
  return error === null ? [] : [el('p', { class: 'file-error conv-action-error', role: 'alert' }, `${error.message} `, mono(error.code, 'muted'))];
}

function deleteButton(): HTMLButtonElement {
  const button = el('button', { type: 'button', class: 'button small' }, 'Delete conversation');
  let armed = false;
  button.addEventListener('click', () => {
    if (armed) {
      void removeConversation();
      return;
    }
    armed = true;
    button.textContent = 'Click again to delete it for good';
    window.setTimeout(() => {
      armed = false;
      button.textContent = 'Delete conversation';
    }, CONFIRM_MS);
  });
  return button;
}

interface Composer {
  readonly form: HTMLFormElement;
  readonly input: HTMLTextAreaElement;
  readonly send: HTMLButtonElement;
  readonly stop: HTMLButtonElement;
}

function createComposer(): Composer {
  const input = el('textarea', { class: 'conv-input', rows: '3', 'aria-label': 'Message to the controlling agent', placeholder: 'Describe the idea, or answer the agent' });
  const send = el('button', { type: 'submit', class: 'button primary' }, 'Send');
  const stop = el('button', { type: 'button', class: 'button' }, 'Stop');
  const hint = el('span', { class: 'muted conv-hint' }, 'Enter sends, Shift+Enter adds a line. While the agent works, your message steers it.');
  const form = el('form', { class: 'conv-compose' }, input, el('div', { class: 'conv-actions' }, send, stop, hint));
  const submit = (): void => {
    const text = input.value.trim();
    if (text !== '' && !send.disabled) {
      void sendMessage(text).then((accepted) => {
        if (accepted && input.value.trim() === text) {
          input.value = '';
        }
      });
    }
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  });
  stop.addEventListener('click', () => {
    void stopTurn();
  });
  return { form, input, send, stop };
}

function nearBottom(): boolean {
  return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - NEAR_BOTTOM_PX;
}

export interface Log {
  readonly root: HTMLOListElement;
  sync(items: readonly ConversationItem[]): void;
}

/** The message list; only the items that changed are rebuilt, and a new tail is appended. */
export function createLog(label = 'Conversation with the controlling agent'): Log {
  const root = el('ol', { class: 'conv-log', role: 'log', 'aria-label': label });
  const records = new Map<string, Known>();
  return {
    root,
    sync(items) {
      const nodes = items.map((item) => {
        const known = records.get(item.id);
        if (known?.item === item) {
          return known.node;
        }
        const node = known !== undefined && patchItem(known.node, known.item, item) ? known.node : itemNode(item, known?.node);
        records.set(item.id, { item, node });
        return node;
      });
      const live = new Set(items.map((item) => item.id));
      [...records.keys()].filter((id) => !live.has(id)).forEach((id) => records.delete(id));
      const current = [...root.children];
      if (current.every((child, index) => child === nodes[index])) {
        root.append(...nodes.slice(current.length));
      } else {
        root.replaceChildren(...nodes);
      }
    },
  };
}

function updateComposer(composer: Composer, open: OpenConversation): void {
  composer.send.replaceChildren(open.working ? 'Steer' : 'Send');
  composer.send.toggleAttribute('disabled', open.sending || open.loadError !== null || open.data === null);
  composer.stop.toggleAttribute('hidden', !open.working);
  composer.input.toggleAttribute('disabled', open.loadError !== null);
}

interface Head {
  readonly back: HTMLAnchorElement;
  readonly title: HTMLElement;
  readonly states: Region;
  readonly problems: Region;
  readonly actions: Region;
}

function updateHead(head: Head, open: OpenConversation, projectId: string): void {
  const link = open.data?.conversation;
  head.back.setAttribute('href', conversationHome(projectId, link));
  head.back.replaceChildren(link?.feature === null || link === undefined ? '← Without a feature' : '← Back to the feature');
  head.title.replaceChildren(open.data?.conversation.title ?? 'Conversation');
  head.states.set([open.working, open.stream], () => stateNodes(open));
  head.problems.set([open.loadError, open.data?.historyError], () => problemNodes(open, projectId));
  head.actions.set(open.actionError, () => actionNodes(open));
}

export function createConversationView(): ConversationView {
  const parts: Head = {
    back: el('a', { class: 'conv-back', href: '/' }, '← Project'),
    title: el('h1', { class: 'conv-title' }, 'Conversation'),
    states: new Region(el('div', { class: 'conv-states', 'aria-live': 'polite' })),
    problems: new Region(el('div', { class: 'conv-problems' })),
    actions: new Region(el('div', { class: 'conv-action-errors' })),
  };
  const head = el('header', { class: 'conv-head' }, parts.back, parts.title, parts.states.root, deleteButton());
  const log = createLog();
  const empty = el('p', { class: 'quiet conv-empty' }, 'Nothing yet. Describe the idea below; the agent will propose how to split it before it registers anything.');
  const composer = createComposer();
  let scrolledFor: string | null = null;
  const root = el('section', { class: 'conv' }, head, parts.problems.root, log.root, empty, parts.actions.root, composer.form);
  return {
    root,
    update(state) {
      const { route } = state;
      const { open } = conversations;
      if (route.name !== 'conversation' || open.key === null) {
        return;
      }
      updateHead(parts, open, route.projectId);
      const stick = scrolledFor !== open.key || nearBottom();
      log.sync(open.items);
      empty.hidden = open.items.length > 0 || open.data === null;
      updateComposer(composer, open);
      if (stick && open.data !== null) {
        scrolledFor = open.key;
        window.scrollTo(0, document.documentElement.scrollHeight);
      }
    },
  };
}
