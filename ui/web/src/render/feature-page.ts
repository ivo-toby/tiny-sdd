import { featureUseLine } from '../use-text.js';
import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import type { FeatureDetail, FeaturesData, FeatureSummary } from '../../../src/api/feature-contract.js';
import { changesPath } from '../diff/paths.js';
import { el, present, type Child } from '../dom.js';
import { featureLine, featureMarker, featureTitle } from '../feature-board.js';
import { changeSignature, changeSizeOf, ensureFeatureChange } from '../feature-changes.js';
import { findFeature, type FoundFeature } from '../feature-lookup.js';
import { featureParts, liveTasks, scopedView, type FeatureParts } from '../feature-parts.js';
import { currentStepOf, isDocStep, PHASE_LABEL, phaseOf, stepStatuses, type StepStatus } from '../feature-steps.js';
import { shownStep, UNSUPPORTED } from '../features-controller.js';
import { features } from '../features-store.js';
import { plural } from '../format.js';
import type { ProjectView } from '../model.js';
import { Region } from '../region.js';
import { taskPath, viewPath, type FeatureStepName } from '../routes.js';
import type { State } from '../store.js';
import { usageRows } from '../usage.js';
import { createDocumentView } from './document-view.js';
import { noticeNode } from './feature-ui.js';
import { interviewSummaryNodes } from './interview-view.js';
import { createPartsSection } from './parts-section.js';
import { stepBarEl } from './step-bar.js';
import { createStepConversations } from './step-conversations.js';
import { usageTable } from './usage-table.js';
import { problemNode } from './problem.js';

const SECTION = 'section-label mono';

export interface FeaturePage {
  readonly root: HTMLElement;
  update(state: State): void;
}

type FeatureRoute = Extract<State['route'], { readonly name: 'feature' }>;

/** `+412 −38` as two spans, so the colour can say what the sign says. */
export function plusMinus(added: number, removed: number): Child[] {
  return [el('span', { class: 'diff-plus' }, `+${String(added)}`), ' ', el('span', { class: 'diff-minus' }, `−${String(removed)}`)];
}

/** The button to the changes of a feature, with their size once known; plain words when no part has a change to show yet. */
export function changesButton(snapshot: ProjectSnapshotData, feature: string): Node {
  const signature = changeSignature(snapshot.tasks, feature);
  if (signature === '') {
    return el('span', { class: 'quiet changes-none' }, 'No changes yet: a part shows its changes once its run is applied.');
  }
  ensureFeatureChange(snapshot.id, feature, signature);
  const size = changeSizeOf(snapshot.id, feature, signature);
  return el(
    'a',
    { class: 'button changes-button', href: changesPath(snapshot.id, { kind: 'feature', id: feature }) },
    'Changes so far',
    ...(size === null ? [] : [' ', ...plusMinus(size.added, size.removed)]),
    size === null ? null : el('span', { class: 'muted changes-files' }, ` · ${plural(size.files, 'file')}`),
  );
}

function statusSentence(summary: FeatureSummary, parts: FeatureParts, proposals: number): string {
  const marker = featureMarker(summary, parts, proposals);
  const line = featureLine(summary, parts);
  if (marker === null) {
    return line;
  }
  return currentStepOf(summary) === 'build' ? `${line} · ${marker}` : marker.charAt(0).toUpperCase() + marker.slice(1);
}

function headNodes(summary: FeatureSummary, parts: FeatureParts, proposals: number): Node[] {
  const step = currentStepOf(summary) ?? 'idea';
  const phase = phaseOf(step);
  const useLine = featureUseLine(summary.usage);
  return [
    el('h1', { class: 'view-title' }, featureTitle(summary)),
    el('span', { class: `phase-badge phase-${phase} mono` }, PHASE_LABEL[phase]),
    el('span', { class: 'muted feature-status' }, statusSentence(summary, parts, proposals)),
    ...(useLine === null ? [] : [el('p', { class: 'muted feature-use', 'data-slot': 'feature-use' }, useLine)]),
  ];
}

function ideaNodes(detail: FeatureDetail | null, legacy: boolean): Node[] {
  const interview = detail?.interview ?? null;
  if (interview !== null) {
    return [el('section', { class: 'card feature-card step-idea', 'aria-label': 'The idea' }, el('h2', { class: SECTION }, 'THE IDEA'), ...interviewSummaryNodes(interview))];
  }
  const why = legacy ? 'This feature has no written texts: its parts were made before the steps of the product phase existed, or without them.' : 'This feature did not start from an interview, so there are no questions and answers to show. The text of what it does is in step 2.';
  return [el('section', { class: 'card feature-card step-idea', 'aria-label': 'The idea' }, el('h2', { class: SECTION }, 'THE IDEA'), el('p', { class: 'muted' }, why))];
}

function deliveredNodes(snapshot: ProjectSnapshotData, feature: string): Node[] {
  const parts = liveTasks(scopedView(snapshot, feature).tasks);
  if (parts.length === 0) {
    return [el('p', { class: 'quiet' }, 'No parts were made for this feature.')];
  }
  const rows = parts.map((task) => el('li', {}, el('a', { href: taskPath(snapshot.id, task.id) }, task.title ?? task.id), ' ', el('span', { class: task.status === 'accepted' ? 'pill pill-ok' : 'pill pill-muted' }, task.status === 'accepted' ? 'accepted' : task.status.replaceAll('_', ' '))));
  return [el('ul', { class: 'delivered-list' }, ...rows)];
}

function costNodes(snapshot: ProjectSnapshotData, feature: string): Node[] {
  const rows = usageRows(snapshot).filter((row) => row.feature === feature);
  return rows.length === 0 ? [el('p', { class: 'quiet' }, 'No use is recorded for this feature.')] : usageTable(rows);
}

function doneNodes(snapshot: ProjectSnapshotData, feature: string, detail: FeatureDetail | null): Node[] {
  const accepted = detail?.acceptance ?? null;
  return [
    el(
      'section',
      { class: 'card feature-card step-done', 'aria-label': 'What was delivered' },
      el('h2', { class: SECTION }, 'WHAT WAS DELIVERED'),
      accepted === null ? null : el('p', { class: 'muted' }, `Accepted by ${accepted.by}.`),
      ...deliveredNodes(snapshot, feature),
      el('h2', { class: SECTION }, 'WHAT IT COST'),
      ...costNodes(snapshot, feature),
      el('h2', { class: SECTION }, 'THE FINAL CHANGES'),
      el('p', {}, changesButton(snapshot, feature)),
    ),
  ];
}

function problemNodes(): Node[] {
  const { error } = features.list;
  if (error === null) {
    return [];
  }
  if (error.code === UNSUPPORTED) {
    return [el('div', { class: 'panel feature-unsupported', role: 'status' }, el('h2', {}, 'This tinysdd cannot run the document loop yet'), el('p', {}, error.message))];
  }
  return [problemNode(error)];
}

function missingNodes(projectId: string, feature: string, loaded: boolean): Node[] {
  if (!loaded) {
    return [el('p', { class: 'muted' }, 'Loading the feature…')];
  }
  return [el('div', { class: 'panel' }, el('p', {}, `There is no feature called ${feature} in this project.`), el('p', {}, el('a', { href: viewPath(projectId, 'features') }, 'Back to the features')))];
}

interface Slots {
  readonly head: Region;
  readonly notices: Region;
  readonly bar: Region;
  readonly idea: Region;
  readonly buildingHead: HTMLElement;
  readonly done: Region;
  readonly missing: Region;
}

function waitingProposals(view: ProjectView, feature: string): number {
  return (view.documentLoop?.waiting ?? []).filter((item) => item.feature === feature && item.kind === 'proposal').length;
}

/** The page of one feature: its title and where it stands, the step bar, and the step on screen with its conversations. */
export function createFeaturePage(): FeaturePage {
  const documentPage = createDocumentView();
  const parts = createPartsSection();
  const conversationsSlot = createStepConversations();
  const slots: Slots = {
    head: new Region(el('header', { class: 'feature-head view-head' })),
    notices: new Region(el('div', { class: 'feature-notices' })),
    bar: new Region(el('div', { class: 'step-bar-slot' })),
    idea: new Region(el('div', { class: 'step-content step-content-idea', hidden: '' })),
    buildingHead: el('div', { class: 'step-content step-content-build', hidden: '' }),
    done: new Region(el('div', { class: 'step-content step-content-done', hidden: '' })),
    missing: new Region(el('div', { class: 'feature-missing', hidden: '' })),
  };
  const changes = new Region(el('div', { class: 'step-changes' }));
  const buildingExtras = el('div', { class: 'step-actions' }, changes.root);
  slots.buildingHead.append(parts.root, buildingExtras);
  const root = el('section', { class: 'view view-feature', hidden: '' }, slots.head.root, slots.notices.root, slots.bar.root, slots.missing.root, slots.idea.root, documentPage.root, slots.buildingHead, slots.done.root, conversationsSlot.root);
  return {
    root,
    update(state) {
      const { route } = state;
      const active = route.name === 'feature';
      root.hidden = !active;
      documentPage.update(state);
      if (!active) {
        parts.leave();
        return;
      }
      drawFeature({ state, route, slots, parts, changes, conversationsSlot, documentPage });
    },
  };
}

interface Drawing {
  readonly state: State;
  readonly route: FeatureRoute;
  readonly slots: Slots;
  readonly parts: ReturnType<typeof createPartsSection>;
  readonly changes: Region;
  readonly conversationsSlot: ReturnType<typeof createStepConversations>;
  readonly documentPage: ReturnType<typeof createDocumentView>;
}

function hide(node: HTMLElement, hidden: boolean): void {
  node.toggleAttribute('hidden', hidden);
}

function showOnly(drawing: Drawing, step: FeatureStepName | null): void {
  const { slots, documentPage } = drawing;
  hide(slots.idea.root, step !== 'idea');
  hide(documentPage.root, step === null || !isDocStep(step));
  hide(slots.buildingHead, step !== 'build');
  if (step !== 'build') {
    drawing.parts.leave();
  }
  hide(slots.done.root, step !== 'accepted');
}

function drawMissing(drawing: Drawing, listed: unknown): void {
  const { route, slots } = drawing;
  slots.head.set(['loading', route.feature], () => [el('h1', { class: 'view-title' }, route.feature)]);
  slots.bar.set(null, () => []);
  hide(slots.missing.root, false);
  slots.missing.set([listed === null, features.list.error], () => (features.list.error === null ? missingNodes(route.projectId, route.feature, listed !== null) : []));
  showOnly(drawing, null);
  hide(drawing.conversationsSlot.root, true);
}

interface Known {
  readonly snapshot: ProjectSnapshotData;
  readonly view: ProjectView;
  readonly found: FoundFeature;
  readonly detail: FeatureDetail | null;
}

function drawStep(drawing: Drawing, known: Known, shown: FeatureStepName): void {
  const { route, slots } = drawing;
  const { snapshot, detail, found } = known;
  const signature = changeSignature(snapshot.tasks, route.feature);
  showOnly(drawing, shown);
  if (shown === 'idea') {
    slots.idea.set([detail?.interview, found.legacy], () => ideaNodes(detail, found.legacy));
  }
  if (shown === 'build') {
    drawing.parts.update(snapshot, route.feature);
    drawing.changes.set([signature, changeSizeOf(snapshot.id, route.feature, signature)], () => [changesButton(snapshot, route.feature)]);
  }
  if (shown === 'accepted') {
    ensureFeatureChange(snapshot.id, route.feature, signature);
    slots.done.set([snapshot.tasks.map((task) => [task.id, task.status, task.title]), detail?.acceptance, usageRows(snapshot).filter((row) => row.feature === route.feature), changeSizeOf(snapshot.id, route.feature, signature)], () => doneNodes(snapshot, route.feature, detail));
  }
}

function drawKnown(drawing: Drawing, known: Known): void {
  const { route, slots } = drawing;
  const { view, found, detail } = known;
  const { summary } = found;
  hide(slots.missing.root, true);
  const current = currentStepOf(summary);
  const shown = shownStep(route) ?? current ?? 'idea';
  const parts = featureParts(view, route.feature);
  const proposals = waitingProposals(view, route.feature);
  const statuses: StepStatus[] = stepStatuses({ summary, detail, parts, legacy: found.legacy });
  slots.head.set([summary.id, summary.title, summary.waits, summary.stage, summary.accepted, summary.usage, parts], () => headNodes(summary, parts, proposals));
  slots.bar.set([route.projectId, route.feature, statuses.map((status) => [status.def.name, status.state, status.reached, status.line]), shown, current], () => [stepBarEl({ projectId: route.projectId, feature: route.feature, statuses, shown, current })]);
  drawStep(drawing, known, shown);
  hide(drawing.conversationsSlot.root, false);
  drawing.conversationsSlot.update({ projectId: route.projectId, feature: route.feature, step: shown });
}

/** The feature of the address, once the list is read or has failed for good (an older CLI): legacy names come from the tasks. */
function lookup(state: State, route: FeatureRoute, listed: FeaturesData | null): FoundFeature | null {
  const view: ProjectView | null = state.snapshot;
  return view === null ? null : findFeature(route.feature, listed, view, listed !== null || features.list.error !== null);
}

function drawFeature(drawing: Drawing): void {
  const { state, route, slots } = drawing;
  const view: ProjectView | null = state.snapshot;
  const snapshot = state.snapshot?.id === route.projectId ? state.snapshot : null;
  const listed = features.list.projectId === route.projectId ? features.list.data : null;
  const found = snapshot === null ? null : lookup(state, route, listed);
  slots.notices.set([features.version, features.list.error], () => present(noticeNode(), ...problemNodes()));
  if (found === null || view === null || snapshot === null) {
    drawMissing(drawing, listed);
    return;
  }
  const detail = features.detail.feature === route.feature ? features.detail.data : null;
  drawKnown(drawing, { snapshot, view, found, detail });
}
