import type { ConversationData, ConversationItem, ConversationSummary } from '../../src/api/conversation-contract.js';
import type { Failure } from './api.js';

export type ConversationStream = 'connecting' | 'live' | 'reconnecting' | 'offline';

/** The conversations of the open project, for the overview. */
export interface ConversationList {
  /** The project the list belongs to; null when none is open. */
  projectId: string | null;
  conversations: readonly ConversationSummary[] | null;
  error: Failure | null;
  creating: boolean;
}

/** The open conversation. */
export interface OpenConversation {
  /** `projectId/conversationId`; null when none is open. */
  key: string | null;
  projectId: string | null;
  conversationId: string | null;
  data: ConversationData | null;
  items: ConversationItem[];
  /** The last frame applied, where a new stream continues. */
  seq: number;
  working: boolean;
  stream: ConversationStream;
  /** The conversation cannot be read at all (not found, deleted, not configured). */
  loadError: Failure | null;
  /** A send or stop that failed; shown in place. */
  actionError: Failure | null;
  sending: boolean;
  /** Counts changes, so the view knows when to draw. */
  version: number;
}

export function emptyList(): ConversationList {
  return { projectId: null, conversations: null, error: null, creating: false };
}

export function emptyOpen(target: { readonly projectId: string; readonly conversationId: string } | null): OpenConversation {
  const key = target === null ? null : `${target.projectId}/${target.conversationId}`;
  return { key, projectId: target?.projectId ?? null, conversationId: target?.conversationId ?? null, data: null, items: [], seq: 0, working: false, stream: 'connecting', loadError: null, actionError: null, sending: false, version: 0 };
}

export const conversations: { list: ConversationList; open: OpenConversation } = { list: emptyList(), open: emptyOpen(null) };
