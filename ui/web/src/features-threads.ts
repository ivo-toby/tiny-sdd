import { onDocument } from './features-controller.js';

export function decideFinding(findingId: string, decision: 'send' | 'leave'): Promise<boolean> {
  return onDocument(`finding:${findingId}`, `findings/${encodeURIComponent(findingId)}`, { decision });
}

/** A comment on a quote of a file of the open document; the writer answers in the background. */
export function addThread(file: string, quote: string, text: string): Promise<boolean> {
  return onDocument('comment', 'threads', { file, quote, text });
}

function threadPath(threadId: string, rest: string): string {
  return `threads/${encodeURIComponent(threadId)}/${rest}`;
}

export function replyThread(threadId: string, text: string): Promise<boolean> {
  return onDocument(`reply:${threadId}`, threadPath(threadId, 'replies'), { text });
}

export function resolveThread(threadId: string): Promise<boolean> {
  return onDocument(`resolve:${threadId}`, threadPath(threadId, 'resolve'), {});
}

export function takeProposal(threadId: string, proposalId: string): Promise<boolean> {
  return onDocument(`take:${threadId}`, threadPath(threadId, `proposals/${encodeURIComponent(proposalId)}/take`), {}, { success: 'The change is in the document.', follow: true });
}

export function rejectProposal(threadId: string, proposalId: string): Promise<boolean> {
  return onDocument(`reject:${threadId}`, threadPath(threadId, `proposals/${encodeURIComponent(proposalId)}/reject`), {});
}
