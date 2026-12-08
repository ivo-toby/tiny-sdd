import type { ConversationFrame, ConversationStep } from '../../src/api/conversation-contract.js';
import * as api from './api.js';
import type { Failure } from './api.js';
import * as conversationApi from './conversation-api.js';
import { applyEvent } from './conversation-model.js';
import { openConversationStream, type OpenStream } from './conversation-stream.js';
import { conversations, emptyList, emptyOpen } from './conversation-store.js';
import { conversationHome, conversationPath, shellProjectId, type Route } from './routes.js';
import { notify } from './store.js';

const LIST_REFRESH_MS = 15_000;
const NOTIFY_MS = 100;
const UNAUTHENTICATED = 'UNAUTHENTICATED';
const DEFAULT_TITLE = 'New conversation';
const MAX_TITLE = 80;

export interface ConversationHooks {
  /** The session is gone: the controller shows the login view. */
  readonly authLost: () => void;
  readonly navigate: (path: string) => void;
}

let hooks: ConversationHooks | undefined;
let stream: OpenStream | undefined;
let notifyTimer: number | undefined;
let listTimer: number | undefined;

function lost(error: Failure): boolean {
  if (error.code === UNAUTHENTICATED) {
    hooks?.authLost();
    return true;
  }
  return false;
}

/** Frames come in bursts; the view is told at most every 100 ms. */
function notifySoon(): void {
  notifyTimer ??= window.setTimeout(() => {
    notifyTimer = undefined;
    notify();
  }, NOTIFY_MS);
}

function isOpen(key: string): boolean {
  return conversations.open.key === key;
}

function keyOf(projectId: string, conversationId: string): string {
  return `${projectId}/${conversationId}`;
}

async function loadList(projectId: string): Promise<void> {
  const reply = await conversationApi.getConversations(projectId);
  if (conversations.list.projectId !== projectId) {
    return;
  }
  if (reply.ok) {
    conversations.list.conversations = reply.data.conversations;
    conversations.list.error = null;
  } else if (!lost(reply.error)) {
    conversations.list.error = reply.error;
  }
  notify();
}

function watchList(projectId: string): void {
  if (conversations.list.projectId === projectId) {
    return;
  }
  stopWatchingList();
  conversations.list = { ...emptyList(), projectId };
  void loadList(projectId);
  listTimer = window.setInterval(() => void loadList(projectId), LIST_REFRESH_MS);
}

function stopWatchingList(): void {
  window.clearInterval(listTimer);
  listTimer = undefined;
  conversations.list = emptyList();
}

function applyFrame(key: string, frame: ConversationFrame): void {
  const { open } = conversations;
  if (!isOpen(key) || frame.seq <= open.seq) {
    return;
  }
  open.seq = frame.seq;
  const applied = applyEvent(open.items, frame.event, frame.seq);
  open.items = applied.items;
  open.working = applied.working ?? open.working;
  open.version += 1;
  notifySoon();
}

async function explainClosed(key: string): Promise<void> {
  const reply = await api.getSession();
  if (!isOpen(key)) {
    return;
  }
  if (reply.ok && !reply.data.authenticated) {
    hooks?.authLost();
    return;
  }
  conversations.open.stream = 'offline';
  notify();
}

function follow(projectId: string, conversationId: string, key: string): void {
  stream?.close();
  stream = openConversationStream(projectId, conversationId, conversations.open.seq, {
    onFrame: (frame) => {
      applyFrame(key, frame);
    },
    onResync: () => {
      if (isOpen(key)) {
        void load(projectId, conversationId, key);
      }
    },
    onDeleted: () => {
      if (isOpen(key)) {
        conversations.open.loadError = { code: 'CONVERSATION_NOT_FOUND', message: 'This conversation was deleted.', retryAfter: null };
        conversations.open.stream = 'offline';
        notify();
      }
    },
    onState: (next) => {
      if (isOpen(key) && conversations.open.stream !== 'offline') {
        conversations.open.stream = next;
        notify();
      }
    },
    onClosed: () => {
      if (isOpen(key)) {
        void explainClosed(key);
      }
    },
  });
}

/** Reads the conversation (history and the state of the running turn) and follows it from there. */
async function load(projectId: string, conversationId: string, key: string): Promise<void> {
  const reply = await conversationApi.getConversation(projectId, conversationId);
  if (!isOpen(key)) {
    return;
  }
  const { open } = conversations;
  if (reply.ok) {
    open.data = reply.data;
    open.items = [...reply.data.items];
    open.seq = reply.data.seq;
    open.working = reply.data.working;
    open.loadError = null;
    open.version += 1;
    follow(projectId, conversationId, key);
  } else if (!lost(reply.error)) {
    open.loadError = reply.error;
  }
  notify();
}

/** Brings the conversation state in line with a route. */
export function syncConversations(route: Route, routeHooks: ConversationHooks): void {
  hooks = routeHooks;
  const projectId = shellProjectId(route);
  if (route.name === 'conversation') {
    enterConversation(route.projectId, route.conversationId);
    watchList(route.projectId);
  } else if (projectId !== null) {
    leaveConversation();
    watchList(projectId);
  } else {
    leaveConversations();
  }
}

function enterConversation(projectId: string, conversationId: string): void {
  const key = keyOf(projectId, conversationId);
  if (conversations.open.key === key) {
    return;
  }
  leaveConversation();
  conversations.open = emptyOpen({ projectId, conversationId });
  void load(projectId, conversationId, key);
}

function leaveConversation(): void {
  stream?.close();
  stream = undefined;
  window.clearTimeout(notifyTimer);
  notifyTimer = undefined;
  conversations.open = emptyOpen(null);
}

/** Closes everything: the session ended or the route has nothing to do with conversations. */
export function leaveConversations(): void {
  leaveConversation();
  stopWatchingList();
}

/** Starts a conversation of the open project and moves into it; a refusal is shown in the section. */
export async function startConversation(projectId: string, link?: { readonly feature: string; readonly step: ConversationStep }): Promise<void> {
  conversations.list.creating = true;
  conversations.list.error = null;
  notify();
  const reply = await conversationApi.createConversation(projectId, link);
  conversations.list.creating = false;
  if (reply.ok) {
    hooks?.navigate(conversationPath(projectId, reply.data.conversation.id));
  } else if (!lost(reply.error)) {
    conversations.list.error = reply.error;
  }
  notify();
}

/** Sends the text; true when the daemon accepted it. A refusal stays in the view and the text with the caller. */
export async function sendMessage(text: string): Promise<boolean> {
  const { open } = conversations;
  const { projectId, conversationId } = open;
  if (projectId === null || conversationId === null) {
    return false;
  }
  open.sending = true;
  open.actionError = null;
  notify();
  const seqBefore = open.seq;
  const reply = await conversationApi.postMessage(projectId, conversationId, text);
  open.sending = false;
  if (reply.ok) {
    // Frames that arrived before this reply already say whether the turn runs (a short turn can settle first).
    open.working = open.seq === seqBefore ? true : open.working;
    nameAfterFirstMessage(text);
  } else if (!lost(reply.error)) {
    open.actionError = reply.error;
  }
  notify();
  return reply.ok;
}

/** The daemon titles a new conversation after its first message; the open page shows the same without asking. */
function nameAfterFirstMessage(text: string): void {
  const { data } = conversations.open;
  if (data?.conversation.title === DEFAULT_TITLE) {
    const title = (text.split('\n')[0] ?? DEFAULT_TITLE).slice(0, MAX_TITLE);
    conversations.open.data = { ...data, conversation: { ...data.conversation, title } };
  }
}

export async function stopTurn(): Promise<void> {
  const { open } = conversations;
  const { projectId, conversationId } = open;
  if (projectId === null || conversationId === null) {
    return;
  }
  open.actionError = null;
  const reply = await conversationApi.postAbort(projectId, conversationId);
  if (!reply.ok && !lost(reply.error)) {
    open.actionError = reply.error;
  }
  notify();
}

/** Deletes the open conversation and goes back to its project. */
export async function removeConversation(): Promise<void> {
  const { open } = conversations;
  const { projectId, conversationId } = open;
  if (projectId === null || conversationId === null) {
    return;
  }
  const home = conversationHome(projectId, open.data?.conversation);
  const reply = await conversationApi.deleteConversation(projectId, conversationId);
  if (reply.ok) {
    hooks?.navigate(home);
  } else if (!lost(reply.error)) {
    open.actionError = reply.error;
    notify();
  }
}
