import type { DocName, DocumentView, FeatureInboxItem, FeatureSnapshotData, FeatureStep, FeatureSummary, FeatureWaits } from '../../src/api/feature-contract.js';
import type { NavCount } from './shell-model.js';

export const STAGES = ['idea', 'brief', 'design', 'slices', 'build', 'accepted'] as const;
export type StageName = (typeof STAGES)[number];

/** `done` is behind the feature, `turn` waits for the operator, `live` is where a model works, `current` is where the feature is without either. */
export type StageTone = 'done' | 'turn' | 'live' | 'current' | 'todo';

export interface StageItem {
  readonly name: StageName;
  readonly tone: StageTone;
  /** True for a design the operator skipped. */
  readonly skipped: boolean;
}

export const DOC_NAMES: readonly DocName[] = ['brief', 'design', 'slices'];

export function docTitle(doc: DocName): string {
  return doc === 'slices' ? 'Slices' : `${doc.charAt(0).toUpperCase()}${doc.slice(1)}`;
}

function currentTone(summary: Pick<FeatureSummary, 'waits'>): StageTone {
  switch (summary.waits.who) {
    case 'operator':
      return 'turn';
    case 'writer':
    case 'reviewer':
      return 'live';
    case 'nobody':
      return 'current';
  }
}

/** The six stages of a feature with where it stands; a stage text this page does not know marks none as current. */
export function stageStrip(summary: Pick<FeatureSummary, 'stage' | 'accepted' | 'waits' | 'documents'>): StageItem[] {
  const at = summary.accepted ? STAGES.length - 1 : STAGES.findIndex((name) => name === summary.stage);
  const skipped = summary.documents?.design.state === 'skipped';
  return STAGES.map((name, index) => {
    let tone: StageTone = 'todo';
    if (index < at || (summary.accepted && index === at)) {
      tone = 'done';
    } else if (index === at) {
      tone = currentTone(summary);
    }
    return { name, tone, skipped: name === 'design' && skipped };
  });
}

export type CardAction =
  | { readonly kind: 'doc'; readonly doc: DocName; readonly label: string; readonly primary: boolean }
  | { readonly kind: 'tasks'; readonly label: string; readonly primary: boolean }
  | { readonly kind: 'register'; readonly label: string; readonly primary: boolean }
  | { readonly kind: 'skip'; readonly label: string; readonly primary: boolean };

function readAction(name: DocName, label: string, primary: boolean): CardAction {
  return { kind: 'doc', doc: name, label, primary };
}

const READ_STEPS: readonly FeatureStep[] = ['approve', 'limit', 'failed', 'stopped'];

/** A draft that came from a file or an interview is read first; only a missing document is "written". */
function startLabel(summary: FeatureSummary, name: DocName): string {
  return summary.documents?.[name].state === 'draft' ? `Read the ${name}` : `Write the ${name}`;
}

/** The step's own button or buttons. */
function stepActions(summary: FeatureSummary): CardAction[] {
  const { step, doc } = summary.waits;
  const name = doc ?? 'brief';
  if (step === 'start') {
    return [readAction(name, startLabel(summary, name), true)];
  }
  if (READ_STEPS.includes(step)) {
    return [readAction(name, `Read the ${name}`, true)];
  }
  if (step === 'writing' || step === 'reviewing') {
    return [readAction(name, step === 'writing' ? 'Follow the writer' : 'Follow the reviewer', true)];
  }
  if (step === 'register') {
    return [{ kind: 'register', label: 'Register tasks', primary: true }, readAction('slices', 'Read the slices', false)];
  }
  if (step === 'run_tasks' || step === 'accepted') {
    return [{ kind: 'tasks', label: 'Open tasks', primary: step === 'run_tasks' }];
  }
  return [];
}

/** A link to every document that exists and is not the one the step is about. */
function documentLinks(summary: FeatureSummary, taken: ReadonlySet<DocName>): CardAction[] {
  const { documents } = summary;
  if (documents === null) {
    return [];
  }
  return DOC_NAMES.filter((name) => !taken.has(name) && documents[name].state !== 'missing').map((name) => readAction(name, docTitle(name), false));
}

/** The next step of a feature as buttons, from what the daemon says it waits for; approval is never offered here, only in the document it binds. */
export function cardActions(summary: FeatureSummary): CardAction[] {
  if (summary.waits.step === 'invalid') {
    return [];
  }
  const actions = stepActions(summary);
  const skippable = summary.waits.doc === 'design' && READ_STEPS.concat('start').includes(summary.waits.step);
  const skip: CardAction[] = skippable ? [{ kind: 'skip', label: 'Skip design…', primary: false }] : [];
  const taken = new Set(actions.flatMap((action) => (action.kind === 'doc' ? [action.doc] : [])));
  return [...actions, ...skip, ...documentLinks(summary, taken)];
}

export type BadgeTone = 'turn' | 'live' | 'ok' | 'bad' | 'quiet';

export interface Badge {
  readonly text: string;
  readonly tone: BadgeTone;
}

export function badgeOf(summary: FeatureSummary): Badge {
  if (!summary.valid) {
    return { text: 'INVALID', tone: 'bad' };
  }
  if (summary.accepted) {
    return { text: 'ACCEPTED', tone: 'ok' };
  }
  switch (summary.waits.who) {
    case 'operator':
      return { text: 'YOUR TURN', tone: 'turn' };
    case 'writer':
      return { text: 'WRITING', tone: 'live' };
    case 'reviewer':
      return { text: 'REVIEWING', tone: 'live' };
    case 'nobody':
      return { text: summary.stage?.toUpperCase() ?? 'WAITING', tone: 'quiet' };
  }
}

export function isTurn(summary: FeatureSummary): boolean {
  return summary.valid && summary.waits.who === 'operator';
}

/** The features of the list that wait for the operator. */
export function turnCount(features: readonly FeatureSummary[]): number {
  return features.filter(isTurn).length;
}

/** Distinct features the daemon's own store says wait for the operator; from the snapshot, so it costs no CLI call. */
export function waitingFeatures(loop: FeatureSnapshotData | null | undefined): number {
  return new Set((loop?.waiting ?? []).map((item) => item.feature)).size;
}

/** Documents that wait for the operator, one inbox card each. */
export function waitingDocuments(loop: FeatureSnapshotData | null | undefined): number {
  return loop?.waiting.length ?? 0;
}

/** The count beside the Features entry of the navigation: amber while something waits, nothing otherwise. */
export function featuresNavCount(loop: FeatureSnapshotData | null | undefined): NavCount | null {
  const waiting = waitingFeatures(loop);
  return waiting === 0 ? null : { text: `${String(waiting)} yours`, tone: 'turn' };
}

export interface FactsText {
  readonly writer: string;
  readonly reviewer: string;
  readonly rounds: string | null;
  readonly findings: string | null;
  readonly questions: number;
}

/** The facts line of a card as text parts; the card colours them. */
export function factsOf(summary: FeatureSummary, threshold: string): FactsText {
  const { findings, rounds } = summary;
  return {
    writer: summary.models.writer ?? 'no writer set',
    reviewer: summary.models.reviewer ?? 'no reviewer set',
    rounds: rounds === null ? null : `${String(rounds.used)} / ${String(rounds.max)}`,
    findings: findings === null ? null : findingsText(findings, threshold),
    questions: summary.openQuestions.total,
  };
}

function findingsText(findings: NonNullable<FeatureSummary['findings']>, threshold: string): string {
  const above = `${String(findings.aboveThreshold)} ≥ ${threshold}`;
  if (findings.belowThreshold === 0) {
    return above;
  }
  const open = findings.belowOpen === 0 ? '' : `, ${String(findings.belowOpen)} open`;
  return `${above} · ${String(findings.belowThreshold)} below${open}`;
}

const KIND_BADGE: Readonly<Record<FeatureInboxItem['kind'], string>> = {
  start: 'START',
  approve: 'APPROVE',
  limit: 'LIMIT',
  failed: 'FAILED',
  stopped: 'STOPPED',
  register: 'REGISTER',
  proposal: 'PROPOSAL',
};

export function inboxBadge(kind: FeatureInboxItem['kind']): string {
  return KIND_BADGE[kind];
}

/** The first characters of a digest, as shown beside the version. */
const SHORT_DIGEST = 6;

export function shortDigest(digest: string | null): string {
  return digest === null ? 'no digest' : digest.slice(0, SHORT_DIGEST);
}

function documentWho(view: Pick<DocumentView, 'doc' | 'state' | 'loop' | 'feature'>): FeatureWaits['who'] {
  const state = view.loop?.state;
  if (state === 'writing') {
    return 'writer';
  }
  if (state === 'reviewing') {
    return 'reviewer';
  }
  const open = view.state !== 'approved' && view.state !== 'skipped';
  return view.feature.stage === view.doc && open ? 'operator' : 'nobody';
}

/** What a document view knows of whose turn it is: a running loop is the writer's or the reviewer's, a document of the current stage that is not approved is the operator's. */
export function documentWaits(view: Pick<DocumentView, 'doc' | 'state' | 'loop' | 'feature'>): Pick<FeatureSummary, 'stage' | 'accepted' | 'waits' | 'documents'> {
  return { stage: view.feature.stage, accepted: view.feature.stage === 'accepted', documents: null, waits: { who: documentWho(view), step: 'approve', doc: view.doc, text: '' } };
}
