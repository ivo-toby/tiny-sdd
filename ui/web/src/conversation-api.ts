import type { ConversationStep, ConversationAbortData, ConversationCreateData, ConversationData, ConversationDeleteData, ConversationFrame, ConversationListData, ConversationSendData } from '../../src/api/conversation-contract.js';
import { call, GET, hasKeys, narrow, post, projectUrl, type Reply } from './api.js';

function isList(value: unknown): value is ConversationListData {
  return hasKeys(value, ['conversations']) && Array.isArray(value['conversations']);
}

function isSummary(value: unknown): boolean {
  return hasKeys(value, ['id', 'title', 'createdAt', 'lastActivityAt', 'running', 'working', 'feature', 'step']) && typeof value['id'] === 'string' && typeof value['title'] === 'string';
}

function isCreated(value: unknown): value is ConversationCreateData {
  return hasKeys(value, ['conversation']) && isSummary(value['conversation']);
}

function isData(value: unknown): value is ConversationData {
  return hasKeys(value, ['conversation', 'items', 'working', 'seq', 'historyError']) && isSummary(value['conversation']) && Array.isArray(value['items']) && typeof value['seq'] === 'number';
}

function isSent(value: unknown): value is ConversationSendData {
  return hasKeys(value, ['mode']) && (value['mode'] === 'prompt' || value['mode'] === 'steer');
}

function isAborted(value: unknown): value is ConversationAbortData {
  return hasKeys(value, ['aborted']) && typeof value['aborted'] === 'boolean';
}

function isDeleted(value: unknown): value is ConversationDeleteData {
  return hasKeys(value, ['deleted']);
}

function isFrame(value: unknown): value is ConversationFrame {
  return hasKeys(value, ['seq', 'at', 'event']) && typeof value['seq'] === 'number' && typeof value['at'] === 'string' && hasKeys(value['event'], ['type']) && typeof value['event']['type'] === 'string';
}

/** A stream frame, or undefined for anything else. The shape of the event itself is the daemon's contract. */
export function parseConversationFrame(text: string): ConversationFrame | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isFrame(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function base(projectId: string): string {
  return `${projectUrl(projectId)}/conversations`;
}

function one(projectId: string, conversationId: string): string {
  return `${base(projectId)}/${encodeURIComponent(conversationId)}`;
}

export async function getConversations(projectId: string): Promise<Reply<ConversationListData>> {
  return narrow(await call(base(projectId), GET), isList, 'the conversations');
}

/** A new conversation; from a feature page it carries the feature and the step it is held in. */
export async function createConversation(projectId: string, link?: { readonly feature: string; readonly step: ConversationStep }): Promise<Reply<ConversationCreateData>> {
  return narrow(await call(base(projectId), post(link)), isCreated, 'the new conversation');
}

export async function getConversation(projectId: string, conversationId: string): Promise<Reply<ConversationData>> {
  return narrow(await call(one(projectId, conversationId), GET), isData, 'the conversation');
}

export async function postMessage(projectId: string, conversationId: string, text: string): Promise<Reply<ConversationSendData>> {
  return narrow(await call(`${one(projectId, conversationId)}/messages`, post({ text })), isSent, 'the send result');
}

export async function postAbort(projectId: string, conversationId: string): Promise<Reply<ConversationAbortData>> {
  return narrow(await call(`${one(projectId, conversationId)}/abort`, post(undefined)), isAborted, 'the stop result');
}

export async function deleteConversation(projectId: string, conversationId: string): Promise<Reply<ConversationDeleteData>> {
  return narrow(await call(one(projectId, conversationId), { method: 'DELETE' }), isDeleted, 'the delete result');
}

/** The stream of a conversation, from the frame after `after`. */
export function conversationStreamUrl(projectId: string, conversationId: string, after: number): string {
  return `${one(projectId, conversationId)}/stream?after=${String(after)}`;
}
