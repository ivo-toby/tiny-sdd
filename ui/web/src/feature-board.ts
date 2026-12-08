import type { FeatureInboxItem, FeatureSummary, FeatureWaits } from '../../src/api/feature-contract.js';
import type { InterviewView } from '../../src/api/interview-contract.js';
import { builtLine, featureParts, partsSentence, type FeatureParts } from './feature-parts.js';
import { currentStepOf, phaseOf, STEP_DEFS, type Phase, type StepDef } from './feature-steps.js';
import { plural } from './format.js';
import { headline, progressText } from './interview-model.js';
import type { ProjectView } from './model.js';
import { featurePath, ideaPath, loosePath, type FeatureStepName } from './routes.js';

/** What the board and the Inbox need of a feature; both the list of the Features view and the project snapshot have it. */
export type FeatureCore = Pick<FeatureSummary, 'id' | 'title' | 'valid' | 'stage' | 'accepted' | 'waits'>;

export function featureTitle(feature: Pick<FeatureCore, 'id' | 'title'>): string {
  return feature.title === null || feature.title.trim() === '' ? feature.id : feature.title;
}

const UNREADABLE = 'cannot be read';

const STEP_SENTENCE: Readonly<Record<FeatureWaits['step'], string | null>> = {
  start: 'waits for you to start it',
  approve: 'waits for you to read it',
  limit: 'the checks still found things; needs your decision',
  failed: 'a run failed; needs you',
  stopped: 'a run was stopped; needs you',
  register: 'waits for you to create the parts',
  invalid: UNREADABLE,
  writing: null,
  reviewing: null,
  run_tasks: null,
  accepted: null,
};

const STEP_LINE: Readonly<Record<FeatureWaits['step'], string>> = {
  start: 'not started yet',
  writing: 'the writer is writing',
  reviewing: 'the reviewer is checking',
  approve: 'written and checked',
  limit: 'written, with remarks left',
  failed: 'the last run failed',
  stopped: 'the last run was stopped',
  register: 'ready to become parts',
  run_tasks: 'being built',
  accepted: 'done',
  invalid: UNREADABLE,
};

/** The one sentence of the amber marker: what the operator is asked, or null when nothing waits for them. */
export function featureMarker(feature: FeatureCore, parts: FeatureParts, proposals: number): string | null {
  if (!feature.valid) {
    return UNREADABLE;
  }
  if (feature.accepted) {
    return null;
  }
  const asked = feature.waits.who === 'operator' ? STEP_SENTENCE[feature.waits.step] : null;
  if (asked !== null) {
    return asked;
  }
  if (proposals > 0) {
    return proposals === 1 ? 'a proposed change waits for your decision' : `${String(proposals)} proposed changes wait for your decision`;
  }
  return currentStepOf(feature) === 'build' ? partsSentence(parts) : null;
}

/** The status line under a title: what is going on with the feature, with no judgement. */
export function featureLine(feature: FeatureCore, parts: FeatureParts): string {
  if (!feature.valid) {
    return 'the change cannot be read';
  }
  if (feature.accepted) {
    return parts.total === 0 ? 'done' : `${plural(parts.total, 'part')} · done`;
  }
  const step = currentStepOf(feature);
  if (step === 'build') {
    return builtLine(parts);
  }
  switch (feature.waits.who) {
    case 'writer':
      return 'the writer is writing';
    case 'reviewer':
      return 'the reviewer is checking';
    case 'operator':
    case 'nobody':
      return STEP_LINE[feature.waits.step];
  }
}

export type CardTone = 'turn' | 'live' | 'quiet';

export interface BoardCard {
  readonly key: string;
  readonly kind: 'feature' | 'interview' | 'loose';
  readonly title: string;
  readonly href: string;
  readonly line: string;
  /** The amber sentence; null when nothing waits for the operator. */
  readonly marker: string | null;
  readonly tone: CardTone;
  /** Parts built and in total, for a feature that is being built. */
  readonly progress: { readonly built: number; readonly total: number } | null;
  /** The part a worker is on now. */
  readonly live: string | null;
}

export interface Lane {
  readonly def: StepDef;
  readonly cards: readonly BoardCard[];
}

export interface Block {
  readonly phase: Phase;
  readonly lanes: readonly Lane[];
}

function toneOf(marker: string | null, parts: FeatureParts, feature: FeatureCore): CardTone {
  if (marker !== null) {
    return 'turn';
  }
  return feature.waits.who === 'writer' || feature.waits.who === 'reviewer' || parts.live.length > 0 ? 'live' : 'quiet';
}

function proposalsOf(waiting: readonly FeatureInboxItem[], feature: string): number {
  return waiting.filter((item) => item.feature === feature && item.kind === 'proposal').length;
}

export interface FeatureCardInput {
  readonly projectId: string;
  readonly feature: FeatureCore;
  readonly view: ProjectView;
  readonly waiting: readonly FeatureInboxItem[];
}

/** A feature as a card of its lane. */
export function featureCard(input: FeatureCardInput): BoardCard {
  const { projectId, feature, view } = input;
  const parts = featureParts(view, feature.id);
  const marker = featureMarker(feature, parts, proposalsOf(input.waiting, feature.id));
  const building = currentStepOf(feature) === 'build';
  return {
    key: `feature:${feature.id}`,
    kind: 'feature',
    title: featureTitle(feature),
    href: featurePath(projectId, feature.id),
    line: featureLine(feature, parts),
    marker,
    tone: toneOf(marker, parts, feature),
    progress: building ? { built: parts.built, total: parts.total } : null,
    live: building ? (parts.live[0] ?? null) : null,
  };
}

const INTERVIEW_LINE = { asking: 'a question waits', failed: 'the interview stopped', other: 'the interviewer is thinking' } as const;

function interviewMarker(interview: InterviewView): string | null {
  if (interview.phase === 'asking') {
    return `asks you question ${String(interview.current ?? interview.questions.length)}`;
  }
  return interview.phase === 'failed' ? 'a step failed; try again' : null;
}

/** An interview without a feature yet: a card in the first lane. */
export function interviewCard(projectId: string, interview: InterviewView): BoardCard {
  const marker = interviewMarker(interview);
  const line = progressText(interview) ?? INTERVIEW_LINE[interview.phase === 'asking' || interview.phase === 'failed' ? interview.phase : 'other'];
  return {
    key: `interview:${interview.id}`,
    kind: 'interview',
    title: headline(interview.sentence),
    href: ideaPath(projectId, interview.id),
    line,
    marker,
    tone: marker === null ? 'live' : 'turn',
    progress: null,
    live: null,
  };
}

export interface LooseCounts {
  readonly parts: number;
  readonly conversations: number;
}

function looseTone(marker: string | null, live: number): BoardCard['tone'] {
  if (marker !== null) {
    return 'turn';
  }
  return live > 0 ? 'live' : 'quiet';
}

/** "Without a feature": the parts, conversations and changes that belong to no feature, in one card of the build block. */
export function looseCard(projectId: string, view: ProjectView, counts: LooseCounts): BoardCard {
  const parts = featureParts(view, null);
  const marker = partsSentence(parts);
  const pieces = [counts.parts === 0 ? null : plural(counts.parts, 'part'), counts.conversations === 0 ? null : plural(counts.conversations, 'conversation')].filter((piece): piece is string => piece !== null);
  return { key: 'loose', kind: 'loose', title: 'Without a feature', href: loosePath(projectId), line: pieces.join(' · '), marker, tone: looseTone(marker, parts.live.length), progress: null, live: null };
}

function counted(count: number, text: string): string | null {
  return count === 0 ? null : `${String(count)} ${text}`;
}

/** What waits for the operator, said so that it adds up: features (and interviews) are counted, the parts without a feature are named on their own. */
function waitingSentence(features: number, loose: boolean): string {
  if (features === 0 && !loose) {
    return 'Nothing waits for you.';
  }
  const own = `${plural(features, 'feature')} ${features === 1 ? 'waits' : 'wait'} for you`;
  if (loose) {
    return features === 0 ? 'The parts without a feature wait for you.' : `${own}, and so do the parts without a feature.`;
  }
  return `${own}.`;
}

export interface BoardInput {
  readonly projectId: string;
  readonly features: readonly FeatureSummary[];
  readonly interviews: readonly InterviewView[];
  readonly view: ProjectView;
  readonly waiting: readonly FeatureInboxItem[];
  /** Null when nothing belongs to no feature. */
  readonly loose: LooseCounts | null;
}

function laneOf(feature: FeatureCore): FeatureStepName {
  return currentStepOf(feature) ?? 'idea';
}

/** The newest feature first, so one that was just made is at the top of its lane; features without a known time come last, by id. */
function newestFirst(features: readonly FeatureSummary[]): FeatureSummary[] {
  return [...features].sort((left, right) => {
    if (left.createdAt === right.createdAt) {
      return left.id.localeCompare(right.id);
    }
    if (left.createdAt === null || right.createdAt === null) {
      return left.createdAt === null ? 1 : -1;
    }
    return right.createdAt.localeCompare(left.createdAt);
  });
}

/** The board: PRODUCT with the lanes 1 to 4 and BUILD with 5 and 6. An interview is a card of lane 1, "Without a feature" one of lane 5. */
export function boardBlocks(input: BoardInput): Block[] {
  const cards = new Map<FeatureStepName, BoardCard[]>(STEP_DEFS.map((def) => [def.name, []]));
  const put = (lane: FeatureStepName, card: BoardCard): void => {
    cards.get(lane)?.push(card);
  };
  for (const interview of [...input.interviews].sort((left, right) => right.createdAt.localeCompare(left.createdAt))) {
    put('idea', interviewCard(input.projectId, interview));
  }
  for (const feature of newestFirst(input.features)) {
    put(laneOf(feature), featureCard({ projectId: input.projectId, feature, view: input.view, waiting: input.waiting }));
  }
  if (input.loose !== null) {
    put('build', looseCard(input.projectId, input.view, input.loose));
  }
  const lanes = STEP_DEFS.map((def) => ({ def, cards: cards.get(def.name) ?? [] }));
  return (['product', 'build'] as const).map((phase) => ({ phase, lanes: lanes.filter((lane) => lane.def.phase === phase) }));
}

/** `4 features: 2 in the product phase, 1 being built, 1 done. Two wait for you.` */
export function boardLead(input: BoardInput): string {
  const lanes = boardBlocks(input).flatMap((block) => block.lanes);
  const all = lanes.flatMap((lane) => lane.cards.map((card) => ({ card, phase: phaseOf(lane.def.name), lane: lane.def.name })));
  const real = all.filter((item) => item.card.kind !== 'loose');
  if (real.length === 0) {
    return 'No feature yet. Start with an idea below.';
  }
  const product = real.filter((item) => item.phase === 'product').length;
  const building = real.filter((item) => item.lane === 'build').length;
  const done = real.filter((item) => item.lane === 'accepted').length;
  const waiting = real.filter((item) => item.card.tone === 'turn').length;
  const looseWaits = all.some((item) => item.card.kind === 'loose' && item.card.tone === 'turn');
  const pieces = [counted(product, 'in the product phase'), counted(building, 'being built'), counted(done, 'done')].filter((piece): piece is string => piece !== null);
  const sentence = `${plural(real.length, 'feature')}: ${pieces.join(', ')}.`;
  return `${sentence} ${waitingSentence(waiting, looseWaits)}`;
}
