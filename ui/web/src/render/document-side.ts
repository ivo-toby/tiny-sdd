import type { DocumentRoundView, DocumentView, FeatureFinding, ProposalView, ThreadView } from '../../../src/api/feature-contract.js';
import { roundStreamUrl } from '../features-api.js';
import { decideFinding, redraw, rejectProposal, replyThread, resolveThread, takeProposal } from '../features-controller.js';
import { documentKey, features, flagOf, setDraft, setFlag } from '../features-store.js';
import { commandBlock, el, mono, muted, present, type Child } from '../dom.js';
import { formatTimestamp } from '../format.js';
import { featureButton, textField } from './feature-ui.js';
import { createLiveRegistry } from './review-live.js';
import { classPill } from './review-rounds.js';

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
  const details = el('details', { class: 'feature-disclosure', ...(open ? { open: '' } : {}) }, el('summary', {}, ...summary), ...body);
  details.addEventListener('toggle', () => {
    setFlag(key, details.open);
  });
  return details;
}

function failureLine(failure: { readonly message: string; readonly code: string } | null): Node | null {
  return failure === null ? null : el('p', { class: FILE_ERROR }, `${failure.message} `, mono(failure.code, 'muted'));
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
  const reject = featureButton({ label: 'Reject', busy: `reject:${thread.id}`, ghost: true }, () => {
    void rejectProposal(thread.id, proposal.id);
  });
  return el(
    'div',
    { class: 'proposal' },
    el('p', { class: 'proposal-by mono' }, `the writer proposes in ${proposal.file}`),
    proposal.explanation === '' ? null : el('p', { class: 'thread-text' }, proposal.explanation),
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
    el('div', { class: THREAD_HEAD }, el('span', { class: 'thread-who' }, 'you'), el('span', { class: 'muted' }, `on ${thread.file.split('/').at(-1) ?? thread.file}`), pillEl(pill.tone, pill.text)),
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

function findingBody(finding: FeatureFinding): Node[] {
  const fact = (name: string, text: string): HTMLParagraphElement => el('p', { class: 'finding-text' }, el('span', { class: 'muted' }, `${name}: `), text);
  return [fact('Wrong', finding.wrong), fact('Expected', finding.expected), fact('Why', finding.why)];
}

function whereOf(finding: FeatureFinding): Node | null {
  if (finding.file === null) {
    return null;
  }
  return mono(finding.line === null ? finding.file : `${finding.file}:${String(finding.line)}`, 'finding-where');
}

function decisionNodes(finding: FeatureFinding): Node {
  if (finding.decision !== null) {
    return el('p', { class: 'muted' }, finding.decision === 'sent' ? 'Sent to the writer; it is in the next round.' : 'Left as it is.');
  }
  const send = featureButton({ label: 'Have it fixed', busy: `finding:${finding.id}` }, () => void decideFinding(finding.id, 'send'));
  const leave = featureButton({ label: 'Leave it', busy: `finding:${finding.id}`, ghost: true }, () => void decideFinding(finding.id, 'leave'));
  return el('div', { class: BUTTONS }, send, leave);
}

function belowEl(finding: FeatureFinding, reviewer: string): HTMLElement {
  return el(
    'article',
    { class: 'card feature-aside-card finding-card', 'data-finding': finding.id },
    el('div', { class: THREAD_HEAD }, el('span', { class: 'thread-reviewer' }, `reviewer ${reviewer}`), classPill(finding.class), el('span', { class: 'muted' }, 'noted, below your threshold')),
    el('p', { class: 'finding-title' }, el('strong', {}, finding.title), ' ', whereOf(finding)),
    ...findingBody(finding),
    decisionNodes(finding),
  );
}

/** Findings of the newest review that are below the threshold, each to send to the writer or to leave. */
export function belowNode(view: DocumentView): Node[] {
  const reviewer = view.settings.reviewer === null ? 'reviewer' : view.settings.reviewer.model;
  return view.below.length === 0 ? [] : [el('h2', { class: 'section-label mono' }, 'SMALL REMARKS FROM THE CHECK'), ...view.below.map((finding) => belowEl(finding, reviewer))];
}

const rounds = createLiveRegistry();

function turnPill(state: string): HTMLElement {
  const running = state === 'running' || state === 'reviewing';
  const tones: Readonly<Record<string, string>> = { failed: 'blocked', done: 'ok' };
  return pillEl(running ? 'running' : (tones[state] ?? 'muted'), state);
}

function countsOf(round: DocumentRoundView): Node | null {
  const counts = round.review.counts;
  if (counts === null) {
    return null;
  }
  const shown = (['P0', 'P1', 'P2', 'P3', 'P4'] as const).filter((name) => counts[name] > 0);
  return el('span', { class: 'review-counts' }, ...(shown.length === 0 ? [muted('no findings')] : shown.map((name) => classPill(name, counts[name]))));
}

function findingLine(finding: FeatureFinding): HTMLLIElement {
  return el('li', { class: 'finding' }, el('div', { class: 'finding-head' }, classPill(finding.class), el('strong', { class: 'finding-title' }, finding.title), finding.source === 'validator' ? el('span', { class: 'muted' }, '(validator)') : null), ...findingBody(finding));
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

function validationLine(round: DocumentRoundView): Node | null {
  const { validation } = round;
  return validation === null || validation.ok ? null : el('p', { class: FILE_ERROR }, `The validator refused the document: ${validation.message ?? ''} `, mono(validation.code ?? '', 'muted'));
}

function writerLines(round: DocumentRoundView): Node[] {
  const { writer } = round;
  const outside = writer.failure?.paths ?? null;
  return present(
    el('p', { class: 'round-turn mono' }, `writer ${writer.model} `, turnPill(writer.state), writer.changed.length === 0 ? null : ` changed ${writer.changed.join(', ')}`),
    failureLine(writer.failure),
    outside === null ? null : el('p', { class: FILE_ERROR }, `Outside the change: ${outside.join(', ')}`),
  );
}

function roundBody(view: DocumentView, round: DocumentRoundView): Node[] {
  const { review } = round;
  const report = review.reportPath === null ? null : el('div', { class: 'round-report' }, el('p', { class: 'muted help' }, 'The report is a file of the project:'), commandBlock(review.reportPath, 'the path of this round’s review report'));
  return present(
    ...writerLines(round),
    validationLine(round),
    el('p', { class: 'round-turn mono' }, `reviewer ${review.reviewer} `, turnPill(review.state)),
    review.summary === null ? null : el('p', { class: 'review-summary' }, review.summary),
    failureLine(review.failure),
    round.findings.length === 0 ? null : el('ul', { class: 'finding-list' }, ...round.findings.map(findingLine)),
    liveNodeOf(view, round),
    report,
  );
}

function roundEl(view: DocumentView, round: DocumentRoundView, newest: boolean): HTMLDetailsElement {
  const key = documentKey(features.open.projectId ?? '', view.feature.id, view.doc);
  const live = liveKeyOf(round) !== null;
  const state = round.writer.state === 'running' ? 'running' : round.review.state;
  return disclosure(`round:${key}:${String(round.n)}`, newest || live, [el('strong', {}, `Round ${String(round.n)}`), ' ', turnPill(state), ' ', countsOf(round), ' ', muted(formatTimestamp(round.startedAt))], ...roundBody(view, round));
}

/** The review rounds, newest open; a round that runs shows its writer or reviewer live. */
export function roundsNode(view: DocumentView): Node[] {
  const list = view.loop === null ? [] : view.loop.rounds;
  const key = documentKey(features.open.projectId ?? '', view.feature.id, view.doc);
  const wanted = new Set(list.flatMap((round) => {
    const who = liveKeyOf(round);
    return who === null ? [] : [`${key}/${String(round.n)}/${who}`];
  }));
  const nodes = list.map((round, index) => roundEl(view, round, index === list.length - 1));
  rounds.keep(wanted);
  return nodes.length === 0 ? [] : [el('h2', { class: 'section-label mono' }, 'REVIEW ROUNDS'), ...nodes];
}
