import type { Task } from '../../src/api/contract.js';
import { featurePlan, goPlan, okPlan, reportOf, revisionBaseRun, sendBackPlan, startPlan, type ActionPlan } from './actions.js';
import { changeOf } from './change-summary.js';
import { changesPath } from './diff/paths.js';
import { goFacts, okFacts, outcomeLines, runToAccept, type FactLine, type OutcomeLine } from './facts-model.js';
import { isRetired, type ProjectView } from './model.js';
import { loopOf } from './review-model.js';
import { taskPath } from './routes.js';
import { partOf, stageOf, stepsOf, type Problem, type StepModel, type TaskStage } from './stage-model.js';
import type { TurnItem } from './turn.js';

/** A section on the left of a card: what gets built, when it is done, or what came out. */
export type Section =
  | { readonly kind: 'markdown'; readonly title: string; readonly markdown: string; readonly caption: string | null }
  | { readonly kind: 'text'; readonly title: string; readonly text: string }
  | { readonly kind: 'outcome'; readonly title: string; readonly lines: readonly OutcomeLine[]; readonly verify: ActionPlan | null };

export type ButtonSpec =
  | { readonly type: 'plan'; readonly plan: ActionPlan; readonly label: string; readonly primary: boolean }
  | { readonly type: 'link'; readonly label: string; readonly href: string }
  | { readonly type: 'panel'; readonly label: string; readonly primary: boolean }
  | { readonly type: 'park'; readonly label: string };

/** The one line under the buttons: who is recorded, with which note or evidence, and "change". */
export interface IdentitySpec {
  readonly plan: ActionPlan;
  /** The review report that will be recorded as the evidence, when there is one; the operator names a file when not. */
  readonly evidence: string | null;
  /** The note that will be recorded; null where no note is asked for. */
  readonly note: string | null;
}

export interface DetailRow {
  readonly term: string;
  readonly value: string;
}

export interface CardSpec {
  readonly key: string;
  readonly taskId: string | null;
  /** The anchor of the card, so a chip of the board can lead to it. */
  readonly anchor: string;
  readonly tag: string;
  readonly heading: string;
  readonly subject: string | null;
  /** A sentence between the steps and the body. */
  readonly intro: string | null;
  readonly steps: readonly StepModel[];
  readonly problem: Problem | null;
  readonly left: readonly Section[];
  readonly right: { readonly title: string; readonly lines: readonly FactLine[] } | null;
  readonly buttons: readonly ButtonSpec[];
  readonly identity: IdentitySpec | null;
  readonly details: readonly DetailRow[];
  readonly command: string;
  readonly sendBack: ActionPlan | null;
}

const TITLE_LEAD = /^task\s+brief\s*[:\-–—]\s*|^task\s*[:\-–—]\s*/iu;

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** The brief's title as a person says it: without "Task brief:" and without the task id in front. Null when nothing is left. */
export function plainTitle(title: string | null, id: string): string | null {
  if (title === null) {
    return null;
  }
  const idLead = new RegExp(`^(?:task\\s+)?${escaped(id)}\\s*[:\\-–—]\\s*`, 'iu');
  const plain = title.trim().replace(TITLE_LEAD, '').replace(idLead, '').trim();
  return plain === '' || plain.toLowerCase() === id.toLowerCase() ? null : plain;
}

function partText(view: ProjectView, task: Task): string {
  const part = partOf(view, task);
  return part === null ? 'This part' : `Part ${String(part.number)} of ${String(part.of)}`;
}

/** "Part 7 of 8: the check command", or the part alone when the brief has no title. The id has its own label. */
export function headingOf(view: ProjectView, task: Task): string {
  const part = partOf(view, task);
  const title = plainTitle(task.title, task.id);
  if (part === null) {
    return title ?? task.id;
  }
  return title === null ? partText(view, task) : `${partText(view, task)}: ${title}`;
}

function builtSections(task: Task): Section[] {
  const summary = task.summary;
  if (summary === null) {
    return [{ kind: 'text', title: 'What gets built', text: 'The brief has no short summary. Read the full brief to see what this part is.' }];
  }
  const built: Section[] = summary.built === '' ? [] : [{ kind: 'markdown', title: 'What gets built', markdown: summary.built, caption: summary.source === 'outcome' ? 'The first paragraph of the brief.' : null }];
  const done: Section[] = summary.doneWhen === null ? [] : [{ kind: 'markdown', title: 'Done when', markdown: summary.doneWhen, caption: null }];
  return [...built, ...done];
}

function verifyPlanOf(task: Task, runId: string | null, lines: readonly OutcomeLine[]): ActionPlan | null {
  const unchecked = lines[0]?.text.startsWith('The checks have not been run') === true;
  return runId !== null && unchecked ? verifyAction(task, runId) : null;
}

function verifyAction(task: Task, runId: string): ActionPlan {
  return {
    key: `verify:${task.id}:${runId}`,
    kind: 'verify',
    taskId: task.id,
    label: 'Run the checks now',
    confirmLabel: 'Run the checks now',
    path: `tasks/${encodeURIComponent(task.id)}/verify`,
    fields: [],
    binds: [],
    confirm: false,
    body: () => ({ runId }),
  };
}

function outcomeSection(projectId: string, view: ProjectView, task: Task): Section {
  const run = runToAccept(view, task, loopOf(view, task.id));
  const lines = outcomeLines(view, task, changeOf(projectId, run));
  return { kind: 'outcome', title: 'What came out', lines, verify: verifyPlanOf(task, run, lines) };
}

/** The items joined with commas, or the fallback when there are none. */
function joinedOr<T extends string | null>(items: readonly string[], fallback: T): string | T {
  return items.length === 0 ? fallback : items.join(', ');
}

function detailsOf(task: Task, run: string | null): DetailRow[] {
  const manifest = (key: string): string | null => {
    const value = task.raw[key];
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const rows: [string, string | null][] = [
    ['Task', task.id],
    ['Brief', task.brief],
    ['Context manifest', manifest('context')],
    ['Checks manifest', manifest('checks')],
    ['Allowed paths', joinedOr(task.allow, 'none')],
    ['Protected paths', joinedOr(task.protect, 'none')],
    ['Depends on', joinedOr(task.dependsOn, null)],
    ['Worker', task.worker],
    ['Run', run],
  ];
  return rows.flatMap(([term, value]) => (value === null ? [] : [{ term, value }]));
}

const READ_BRIEF = 'Read the full brief';
const LOOK = 'Look at the changes';

function briefLink(projectId: string, task: Task): ButtonSpec {
  return { type: 'link', label: READ_BRIEF, href: taskPath(projectId, task.id) };
}

function changesLink(projectId: string, runId: string | null): ButtonSpec[] {
  return runId === null ? [] : [{ type: 'link', label: LOOK, href: changesPath(projectId, { kind: 'run', id: runId }) }];
}

interface Parts {
  readonly projectId: string;
  readonly view: ProjectView;
  readonly item: TurnItem;
  readonly task: Task;
  readonly stage: TaskStage;
}

function base(parts: Parts, tag: string, heading: string): Pick<CardSpec, 'key' | 'taskId' | 'anchor' | 'tag' | 'heading' | 'steps' | 'problem' | 'command' | 'details' | 'subject' | 'intro' | 'left' | 'right' | 'buttons' | 'identity' | 'sendBack'> {
  const { view, item, task, stage } = parts;
  return {
    key: item.key,
    taskId: task.id,
    anchor: `card-${task.id}`,
    tag,
    heading,
    subject: null,
    intro: null,
    steps: stepsOf(view, task, stage),
    problem: stage.problem,
    left: [],
    right: null,
    buttons: [],
    identity: null,
    command: item.command,
    details: detailsOf(task, runToAccept(view, task, loopOf(view, task.id))),
    sendBack: null,
  };
}

function goCard(parts: Parts, again: boolean): CardSpec {
  const { view, task, projectId } = parts;
  const plan = goPlan(task, again);
  const approveOnly: ActionPlan = { ...plan, key: `approve:${task.id}`, kind: 'approve', label: 'Approve without starting', confirmLabel: 'Approve task', path: `tasks/${encodeURIComponent(task.id)}/approve` };
  return {
    ...base(parts, 'YOUR TURN', headingOf(view, task)),
    subject: null,
    intro: again ? 'Something this part depends on changed after you said go, so it needs your go again.' : null,
    left: builtSections(task),
    right: { title: 'What happens when you say go', lines: goFacts(view, task) },
    buttons: [{ type: 'plan', plan, label: plan.label, primary: true }, briefLink(projectId, task), { type: 'plan', plan: approveOnly, label: approveOnly.label, primary: false }, { type: 'park', label: 'Not yet' }],
    identity: { plan, evidence: null, note: plan.note ?? null },
  };
}

function startIntro(task: Task): string {
  return task.review?.verdict === 'revision' ? 'It was sent back with your remark. Start the worker to build it again.' : 'It is approved, but no worker is running on it yet.';
}

function startCard(parts: Parts): CardSpec {
  const { view, task, projectId } = parts;
  const plan = startPlan(task, revisionBaseRun(view, task));
  const failed = parts.stage.problem !== null;
  return {
    ...base(parts, 'YOUR TURN', headingOf(view, task)),
    subject: null,
    intro: failed ? null : startIntro(task),
    left: builtSections(task),
    right: { title: 'What happens when you start the worker', lines: goFacts(view, task) },
    buttons: [{ type: 'plan', plan, label: failed ? 'Start the worker again' : 'Start the worker', primary: true }, briefLink(projectId, task), { type: 'park', label: 'Not yet' }],
  };
}

function okButtons(parts: Parts, run: string | null, primary: boolean): { buttons: ButtonSpec[]; identity: IdentitySpec; sendBack: ActionPlan | null } {
  const { view, task, projectId } = parts;
  const report = reportOf(view, task);
  const plan = okPlan(task, run, report);
  const sendBack = run === null ? null : sendBackPlan(task, run);
  const ok: ButtonSpec = { type: 'plan', plan, label: primary ? plan.label : 'OK anyway: take it into the project', primary };
  const back: ButtonSpec[] = sendBack === null ? [] : [{ type: 'panel', label: sendBack.label, primary: !primary }];
  return { buttons: primary ? [ok, ...changesLink(projectId, run), ...back] : [...back, ok, ...changesLink(projectId, run)], identity: { plan, evidence: report, note: null }, sendBack };
}

function okIntro(primary: boolean, reviewed: boolean): string {
  if (!primary) {
    return 'The review needs your decision.';
  }
  return reviewed ? 'It is built and reviewed.' : 'It is built.';
}

function okCard(parts: Parts, primary: boolean): CardSpec {
  const { view, task, projectId } = parts;
  const run = runToAccept(view, task, loopOf(view, task.id));
  const reviewed = loopOf(view, task.id)?.state === 'clean';
  return {
    ...base(parts, 'YOUR TURN', headingOf(view, task)),
    intro: okIntro(primary, reviewed),
    left: [outcomeSection(projectId, view, task)],
    right: { title: 'What happens when you say OK', lines: okFacts(view, task) },
    ...okButtons(parts, run, primary),
  };
}

function staleCard(parts: Parts): CardSpec {
  const { view, task, projectId } = parts;
  return {
    ...base(parts, 'YOUR TURN', headingOf(view, task)),
    intro: 'It changed since you accepted it. Its files or its inputs changed after your OK. Look at the changes, then say OK again to record it as accepted.',
    right: { title: 'What happens when you say OK', lines: okFacts(view, task) },
    ...okButtons({ ...parts, projectId }, task.applied?.runId ?? null, true),
  };
}

function blockedCard(parts: Parts): CardSpec {
  const { view, task, projectId } = parts;
  const waiting = task.blockedBy;
  if (waiting.length > 0) {
    return {
      ...base(parts, 'WAITING', headingOf(view, task)),
      subject: null,
      intro: `It waits for ${waiting.join(', ')} to be accepted first. There is nothing to do here yet.`,
      left: builtSections(task),
      buttons: waiting.map((id): ButtonSpec => ({ type: 'link', label: `Open ${id}`, href: taskPath(projectId, id) })),
    };
  }
  const plan = goPlan(task, true);
  return {
    ...base(parts, 'WAITING', headingOf(view, task)),
    subject: null,
    intro: 'A review said this part is blocked, and its approval no longer counts. When the cause is fixed, say go again.',
    left: builtSections(task),
    right: { title: 'What happens when you say go', lines: goFacts(view, task) },
    buttons: [{ type: 'plan', plan, label: plan.label, primary: true }, briefLink(projectId, task)],
    identity: { plan, evidence: null, note: plan.note ?? null },
  };
}

type CardBuilder = (parts: Parts) => CardSpec;

// 'accept-feature' has its own card (`featureCard`); the table stays total by falling back to the blocked card.
const CARD_BUILDERS: Readonly<Record<TurnItem['kind'], CardBuilder>> = {
  approve: (parts) => goCard(parts, false),
  reapprove: (parts) => goCard(parts, true),
  start: startCard,
  blocked: blockedCard,
  stale: staleCard,
  'review-limit': (parts) => okCard(parts, false),
  'review-failed': (parts) => okCard(parts, false),
  'review-clean': (parts) => okCard(parts, true),
  apply: (parts) => okCard(parts, true),
  review: (parts) => okCard(parts, true),
  'accept-feature': blockedCard,
};

/** The card of a task that waits for the operator or reports a block, in the words of the four steps. */
export function taskCard(projectId: string, view: ProjectView, item: TurnItem, task: Task): CardSpec {
  const parts: Parts = { projectId, view, item, task, stage: stageOf(view, task) };
  return CARD_BUILDERS[item.kind](parts);
}

/** The card of a feature whose parts are all accepted. */
export function featureCard(projectId: string, view: ProjectView, item: TurnItem): CardSpec | null {
  if (item.feature === null) {
    return null;
  }
  const open = view.tasks.filter((task) => task.feature === item.feature && !isRetired(task));
  const plan = featurePlan(item.feature, view.tasks);
  return {
    key: item.key,
    taskId: null,
    anchor: `card-feature-${item.feature}`,
    tag: 'YOUR TURN',
    heading: `Feature ${item.feature} is ready to accept`,
    subject: null,
    intro: `All ${String(open.length)} parts are accepted. Accepting the feature runs its final check first, then closes it.`,
    steps: [],
    problem: null,
    left: [],
    right: { title: 'What happens when you accept', lines: [[{ text: "→ the feature's final check runs" }], [{ text: '→ the feature is recorded as accepted by you' }]] },
    buttons: [{ type: 'plan', plan, label: 'Accept the feature', primary: true }, { type: 'link', label: LOOK, href: changesPath(projectId, { kind: 'feature', id: item.feature }) }],
    identity: { plan, evidence: null, note: plan.note ?? null },
    details: [{ term: 'Feature', value: item.feature }],
    command: item.command,
    sendBack: null,
  };
}
