import type { DocumentRoundView, DocumentView, FeatureFinding, ProposalView, ThreadView } from '../../../src/api/feature-contract.js';
import { roundStreamUrl } from '../features-api.js';
import { decideFinding, redraw, rejectProposal, replyThread, resolveThread, takeProposal } from '../features-controller.js';
import { documentKey, features, flagOf, setDraft, setFlag } from '../features-store.js';
import { el, mono, present, type Child } from '../dom.js';
import { formatTimestamp, plural } from '../format.js';
import { featureButton, textField } from './feature-ui.js';
import { createLiveRegistry } from './review-live.js';
import { classPill } from './review-rounds.js';
import { problemNode } from './problem.js';
import { roundUseLine } from '../use-text.js';

const CLOSED: readonly string[] = ['taken', 'rejected', 'resolved'];
const QUOTE_CHARS = 90;
const THREAD_HEAD = 'thread-head mono';
const FILE_ERROR = 'file-error';
const BUTTONS = 'feature-buttons';

function short(text: string): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS)}…` : flat;
}

/** A disclosure whose open state is kept in the store, so a redraw does not close it. */
function disclosure(key: string, fallback: boolean, summary: Child[], ...body: Child[]): HTMLDetailsElement {
  const open = flagOf(key, fallback);
  const head = el('summary', {}, ...summary);
  const details = el('details', { class: 'feature-disclosure', ...(open ? { open: '' } : {}) }, head, ...body);
  // Only the operator's own click is remembered. A `toggle` also fires when an open element is put on the page, and remembering
  // that kept every round open that had once been the newest.
  head.addEventListener('click', () => {
    setFlag(key, !details.open);
  });
  return details;
}

function failureLine(failure: { readonly message: string; readonly code: string } | null): Node | null {
  return failure === null ? null : problemNode(failure);
}

/** Old and new text as `−` and `+` lines: the sign says it too, colour only helps. */
function diffEl(oldText: string, newText: string): HTMLElement {
  const lines = (text: string, sign: string, tone: string): HTMLElement[] =>
    text.split('\n').map((line) => el('div', { class: `diff-line ${tone}` }, el('span', { class: 'diff-sign', 'aria-hidden': 'true' }, sign), el('span', { class: 'visually-hidden' }, tone === 'diff-del' ? 'removed: ' : 'added: '), line));
  return el('div', { class: 'proposal-diff mono' }, ...lines(oldText, '−', 'diff-del'), ...lines(newText, '+', 'diff-add'));
}

function refusalText(proposal: ProposalView): string | null {
  const { applicable } = proposal;
  return applicable === null || applicable.ok ? null : `${applicable.message} (${applicable.code})`;
}

function proposalEl(thread: ThreadView, proposal: ProposalView): HTMLElement {
  const refusal = refusalText(proposal);
  const take = featureButton({ label: 'Use this text', busy: `take:${thread.id}`, turn: true, refusal }, () => {
    void takeProposal(thread.id, proposal.id);
  });
  const another = featureButton({ label: 'Not like this…', key: `notlike:${thread.id}` }, () => {
    setFlag(`reply-open:${thread.id}`, true);
    redraw();
  });
  const reject = featureButton({ label: 'Keep the old text', busy: `reject:${thread.id}`, ghost: true }, () => {
    void rejectProposal(thread.id, proposal.id);
  });
  return el(
    'div',
    { class: 'proposal' },
    el('p', { class: 'proposal-by muted' }, 'The writer suggests this change to the words you quoted:'),
    diffEl(proposal.old, proposal.new),
    el('div', { class: BUTTONS }, take, another, reject),
    refusal === null ? null : el('p', { class: 'feature-refusal muted' }, `Use this text is off: ${refusal}`),
  );
}

function replyBox(thread: ThreadView): HTMLElement {
  const key = `reply:${thread.id}`;
  const text = textField(key, 'textarea', { 'aria-label': 'Your reply to the writer', placeholder: thread.proposal === null ? 'Answer the writer' : 'What would you rather see?' });
  const send = featureButton({ label: 'Send reply', busy: key, primary: true }, () => {
    if (text.value.trim() !== '') {
      void replyThread(thread.id, text.value).then((sent) => {
        if (sent) {
          setDraft(key, '');
          setFlag(`reply-open:${thread.id}`, false);
          redraw();
        }
      });
    }
  });
  const resolve = featureButton({ label: 'Resolve', busy: `resolve:${thread.id}`, ghost: true }, () => {
    void resolveThread(thread.id);
  });
  return el('div', { class: 'thread-reply' }, text, el('div', { class: BUTTONS }, send, resolve));
}

const THREAD_PILL: Readonly<Record<ThreadView['state'], { readonly tone: string; readonly text: string }>> = {
  open: { tone: 'running', text: 'waiting for the writer' },
  answering: { tone: 'running', text: 'the writer answers' },
  proposed: { tone: 'turn', text: 'proposal waits for you' },
  noted: { tone: 'ok', text: 'answered, no change' },
  taken: { tone: 'muted', text: 'taken' },
  rejected: { tone: 'muted', text: 'rejected' },
  resolved: { tone: 'muted', text: 'resolved' },
  failed: { tone: 'blocked', text: 'failed' },
};

function pillEl(tone: string, text: string): HTMLElement {
  return el('span', { class: `pill pill-${tone}` }, tone === 'running' ? el('span', { class: 'pulse', 'aria-hidden': 'true' }) : null, text);
}

function messageEl(message: ThreadView['messages'][number]): HTMLElement {
  return el('div', { class: `thread-message thread-${message.role}` }, el('span', { class: 'mono thread-role' }, message.role === 'operator' ? 'you' : 'writer'), el('p', { class: 'thread-text' }, message.text));
}

/** What the operator can do with a thread: reply when the writer has answered or failed, or after "Not like this…". */
function threadActions(thread: ThreadView): Node | null {
  const waiting = thread.state === 'answering' || thread.state === 'open' || CLOSED.includes(thread.state);
  if (waiting) {
    return null;
  }
  const open = flagOf(`reply-open:${thread.id}`) || thread.state === 'noted' || thread.state === 'failed';
  return open ? el('div', { class: 'thread-actions' }, replyBox(thread)) : null;
}

function threadEl(thread: ThreadView): HTMLElement {
  const pill = THREAD_PILL[thread.state];
  const quote = el('blockquote', { class: 'thread-quote mono', title: thread.quote }, short(thread.quote));
  const proposal = thread.state === 'proposed' && thread.proposal !== null ? proposalEl(thread, thread.proposal) : null;
  return el(
    'article',
    { class: `card feature-aside-card thread thread-${thread.state}${thread.state === 'proposed' ? ' thread-turn' : ''}`, 'data-thread': thread.id },
    el('div', { class: THREAD_HEAD }, el('span', { class: 'thread-who' }, 'you'), pillEl(pill.tone, pill.text)),
    quote,
    ...thread.messages.map(messageEl),
    failureLine(thread.failure),
    proposal,
    threadActions(thread),
  );
}

/** Comment threads with their proposals; the ones that ended are folded away. */
export function threadsNode(view: DocumentView): Node[] {
  if (view.threads.length === 0) {
    return [el('p', { class: 'muted help' }, 'No comments yet. Select text in the document, or use the comment control of a block. The writer answers with a proposed change, never with a silent edit.')];
  }
  const open = view.threads.filter((thread) => !CLOSED.includes(thread.state));
  const closed = view.threads.filter((thread) => CLOSED.includes(thread.state));
  const key = documentKey(features.open.projectId ?? '', view.feature.id, view.doc);
  const folded = closed.length === 0 ? null : disclosure(`closed-threads:${key}`, false, [`Closed threads (${String(closed.length)})`], ...closed.map(threadEl));
  return present(...open.map(threadEl), folded);
}

function findingFact(name: string, text: string): HTMLParagraphElement {
  return el('p', { class: 'finding-text' }, el('span', { class: 'muted' }, `${name}: `), text);
}

function decisionNodes(finding: FeatureFinding): Node {
  if (finding.decision !== null) {
    return el('p', { class: 'muted' }, finding.decision === 'sent' ? 'It will be fixed in the next round.' : 'Left as it is.');
  }
  const leave = featureButton({ label: 'Leave this one as it is', busy: `finding:${finding.id}`, ghost: true }, () => void decideFinding(finding.id, 'leave'));
  return el('div', { class: BUTTONS }, leave);
}

function belowEl(finding: FeatureFinding): HTMLElement {
  return el('article', { class: 'card feature-aside-card finding-card', 'data-finding': finding.id }, el('p', { class: 'finding-title' }, el('strong', {}, finding.title)), findingFact('Wrong', finding.wrong), findingFact('Expected', finding.expected), decisionNodes(finding));
}

/** Findings of the newest review that are below the threshold, each to send to the writer or to leave. */
export function belowNode(view: DocumentView): Node[] {
  if (view.below.length === 0) {
    return [];
  }
  const help = 'The reviewer found these small points. They need no answer from you: the next round fixes them, unless you leave one as it is. They never start a round by themselves.';
  return [el('h2', { class: 'section-label mono' }, 'SMALL REMARKS FROM THE CHECK'), el('p', { class: 'muted aside-help' }, help), ...view.below.map(belowEl)];
}

const rounds = createLiveRegistry();


function findingLine(finding: FeatureFinding): HTMLLIElement {
  const row = (name: string, text: string): HTMLElement => el('div', { class: 'finding-row' }, el('span', { class: 'finding-label' }, name), el('p', { class: 'finding-text' }, text));
  return el(
    'li',
    { class: 'finding' },
    el('div', { class: 'finding-head' }, classPill(finding.class), el('strong', { class: 'finding-title' }, finding.title), finding.source === 'validator' ? el('span', { class: 'muted' }, '(validator)') : null),
    row('Wrong', finding.wrong),
    row('Expected', finding.expected),
    row('Why', finding.why),
  );
}

/** Who of a round can be watched now: the key of its stream, or null. */
function liveKeyOf(round: DocumentRoundView): 'writer' | 'reviewer' | null {
  if (round.writer.live) {
    return 'writer';
  }
  return round.review.live ? 'reviewer' : null;
}

function liveNodeOf(view: DocumentView, round: DocumentRoundView): HTMLElement | null {
  const { projectId } = features.open;
  const who = liveKeyOf(round);
  if (who === null || projectId === null) {
    return null;
  }
  const at = { projectId, feature: view.feature.id, doc: view.doc };
  return rounds.node(`${documentKey(projectId, view.feature.id, view.doc)}/${String(round.n)}/${who}`, { who, url: (after) => roundStreamUrl(at, round.n, after) });
}

/** The model that works on the document now, with what it does step by step; null when none works. */
export function liveNode(view: DocumentView): HTMLElement | null {
  const round = view.loop?.rounds.at(-1);
  return round === undefined ? null : liveNodeOf(view, round);
}

function validationLine(round: DocumentRoundView): Node | null {
  const { validation } = round;
  return validation === null || validation.ok ? null : el('p', { class: FILE_ERROR }, `The validator refused the document: ${validation.message ?? ''} `, mono(validation.code ?? '', 'muted'));
}

/** How a round ended, in a few words, with the tone of its pill. */
export function roundOutcome(round: Pick<DocumentRoundView, 'writer' | 'review' | 'findings' | 'blocking'>): { readonly tone: string; readonly text: string } {
  const ended: Readonly<Record<string, { readonly tone: string; readonly text: string } | undefined>> = {
    'running/': { tone: 'running', text: 'the writer is writing' },
    'failed/': { tone: 'blocked', text: 'the writing did not finish' },
    '/running': { tone: 'running', text: 'the reviewer is checking' },
    '/reviewing': { tone: 'running', text: 'the reviewer is checking' },
    '/failed': { tone: 'blocked', text: 'the check did not run' },
    '/skipped': { tone: 'blocked', text: 'refused before the check' },
    '/stopped': { tone: 'muted', text: 'stopped' },
  };
  const special = ended[`${round.writer.state}/`] ?? ended[`/${round.review.state}`];
  if (special !== undefined) {
    return special;
  }
  if (round.review.state !== 'done') {
    return { tone: 'muted', text: 'not checked yet' };
  }
  const remarks = round.findings.length - round.blocking;
  if (round.blocking > 0) {
    return { tone: 'turn', text: `${String(round.blocking)} to fix${remarks > 0 ? `, ${plural(remarks, 'remark')}` : ''}` };
  }
  return { tone: 'ok', text: remarks > 0 ? `nothing to fix, ${plural(remarks, 'remark')}` : 'nothing found' };
}

function useLineNode(round: DocumentRoundView): Node | null {
  const line = roundUseLine(round.use);
  return line === null ? null : el('p', { class: 'round-use muted' }, line);
}

function writerLines(round: DocumentRoundView): Node[] {
  const { writer } = round;
  const outside = writer.failure?.paths ?? null;
  return present(failureLine(writer.failure), outside === null ? null : el('p', { class: FILE_ERROR }, `Outside the change: ${outside.join(', ')}`));
}

function findingGroup(title: string, findings: readonly FeatureFinding[]): Node[] {
  return findings.length === 0 ? [] : [el('h4', { class: 'round-group' }, `${title} (${String(findings.length)})`), el('ul', { class: 'finding-list' }, ...findings.map(findingLine))];
}

function roundBody(round: DocumentRoundView): Node[] {
  const { review, writer } = round;
  const blocks = (finding: FeatureFinding): boolean => finding.source === 'validator' || finding.aboveThreshold;
  const confirming = typeof review.confirms === 'number' ? el('p', { class: 'round-who muted' }, `This check only confirmed round ${String(review.confirms)}: are its points fixed, and did the fix break anything. What it came across besides that is a small remark.`) : null;
  const changed = writer.changed.length === 0 ? '' : ` It changed ${writer.changed.join(', ')}.`;
  return present(
    el('p', { class: 'round-who muted' }, `Written by ${writer.model}, checked by ${review.reviewer}.${changed}`),
    confirming,
    ...writerLines(round),
    useLineNode(round),
    validationLine(round),
    failureLine(review.failure),
    review.summary === null ? null : el('blockquote', { class: 'round-verdict' }, el('span', { class: 'finding-label' }, 'The reviewer says'), el('p', { class: 'review-summary' }, review.summary)),
    ...findingGroup('To fix', round.findings.filter(blocks)),
    ...findingGroup('Small remarks, fixed along in the next round', round.findings.filter((finding) => !blocks(finding))),
    review.reportPath === null ? null : el('p', { class: 'round-report muted' }, 'Full report: ', mono(review.reportPath)),
  );
}

function roundEl(view: DocumentView, round: DocumentRoundView, newest: boolean): HTMLDetailsElement {
  const key = documentKey(features.open.projectId ?? '', view.feature.id, view.doc);
  const live = liveKeyOf(round) !== null;
  const outcome = roundOutcome(round);
  const details = disclosure(`round:${key}:${String(round.n)}`, newest || live, [el('strong', {}, `Round ${String(round.n)}`), pillEl(outcome.tone, outcome.text), el('span', { class: 'round-when muted' }, formatTimestamp(round.startedAt))], ...roundBody(round));
  details.classList.add('round');
  return details;
}

/** The check rounds, newest first and open; a round that runs shows its writer or reviewer live. */
export function roundsNode(view: DocumentView): Node[] {
  const list = view.loop === null ? [] : view.loop.rounds;
  const key = documentKey(features.open.projectId ?? '', view.feature.id, view.doc);
  const wanted = new Set(list.flatMap((round) => {
    const who = liveKeyOf(round);
    return who === null ? [] : [`${key}/${String(round.n)}/${who}`];
  }));
  const nodes = list.map((round, index) => roundEl(view, round, index === list.length - 1)).reverse();
  rounds.keep(wanted);
  return nodes.length === 0 ? [] : [el('h3', { class: 'technical-title' }, 'Check rounds, newest first'), el('div', { class: 'round-list' }, ...nodes)];
}
