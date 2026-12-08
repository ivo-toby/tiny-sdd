import type { FeatureSummary } from '../../../src/api/feature-contract.js';
import type { InterviewView } from '../../../src/api/interview-contract.js';
import { conversations } from '../conversation-store.js';
import { el, mono } from '../dom.js';
import { boardBlocks, boardLead, type Block, type BoardCard, type BoardInput, type Lane } from '../feature-board.js';
import { legacyFeature, legacyNames } from '../feature-lookup.js';
import { PHASE_LABEL, PHASE_NOTE } from '../feature-steps.js';
import { UNSUPPORTED } from '../features-controller.js';
import { features } from '../features-store.js';
import type { ProjectView } from '../model.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { noticeNode } from './feature-ui.js';
import { createNewIdea } from './new-idea.js';
import { conversationsOf } from './step-conversations.js';

export interface FeaturesView {
  readonly root: HTMLElement;
  update(state: State): void;
}

function cardEl(card: BoardCard): HTMLElement {
  const classes = ['fc', `fc-${card.tone}`, `fc-${card.kind}`];
  const bar = card.progress === null || card.progress.total === 0 ? null : el('progress', { class: 'fc-bar', max: String(card.progress.total), value: String(card.progress.built), 'aria-label': `${String(card.progress.built)} of ${String(card.progress.total)} parts built` });
  return el(
    'a',
    { class: classes.join(' '), href: card.href, 'data-card': card.key, 'data-feature': card.kind === 'feature' ? card.key.slice('feature:'.length) : undefined, 'data-tone': card.tone },
    el('b', { class: 'fc-title' }, card.title),
    card.line === '' ? null : el('span', { class: 'fc-line' }, card.line),
    bar,
    card.marker === null ? null : el('span', { class: 'fc-marker' }, el('span', { class: 'fc-dot', 'aria-hidden': 'true' }, '●'), ` ${card.marker}`),
    card.live === null ? null : el('span', { class: 'fc-live' }, '◦ worker builds ', mono(card.live)),
  );
}

function laneEl(lane: Lane): HTMLElement {
  return el(
    'div',
    { class: 'lane', 'data-lane': lane.def.name },
    el('h3', { class: 'lane-cap mono' }, `${String(lane.def.number)} · ${lane.def.label.toUpperCase()}`),
    lane.cards.length === 0 ? el('span', { class: 'lane-empty' }, 'nothing right now') : el('div', { class: 'lane-cards' }, ...lane.cards.map(cardEl)),
  );
}

function blockEl(block: Block): HTMLElement {
  return el(
    'div',
    { class: `block block-${block.phase}`, 'data-phase': block.phase },
    el('div', { class: 'block-head' }, el('h2', { class: `block-name mono cap-${block.phase}` }, PHASE_LABEL[block.phase]), el('span', { class: 'muted block-note' }, PHASE_NOTE[block.phase])),
    el('div', { class: 'lanes' }, ...block.lanes.map(laneEl)),
  );
}

function unsupported(message: string): HTMLElement {
  return el('div', { class: 'panel feature-unsupported', role: 'status' }, el('h2', {}, 'This tinysdd cannot run the document loop yet'), el('p', {}, message), el('p', { class: 'muted' }, 'The product phase needs a tinysdd with the change commands. The parts of this project work as before.'));
}

function inputOf(projectId: string, view: ProjectView): BoardInput {
  const listed: readonly FeatureSummary[] = features.list.projectId === projectId ? (features.list.data?.features ?? []) : [];
  const known = new Set(listed.map((item) => item.id));
  const legacy = legacyNames(view, known).map((id) => legacyFeature(id, view));
  const interviews: readonly InterviewView[] = view.documentLoop?.interviews ?? [];
  const parts = view.tasks.filter((task) => task.feature === null).length;
  const talks = conversationsOf(conversations.list.projectId === projectId ? conversations.list.conversations : null, { feature: null, step: null }).length;
  return { projectId, features: [...listed, ...legacy], interviews, view, waiting: view.documentLoop?.waiting ?? [], loose: parts + talks === 0 ? null : { parts, conversations: talks } };
}

/** The view of the open project, or null while its snapshot is not the open project's. */
function viewOf(state: State, projectId: string): ProjectView | null {
  return state.snapshot?.id === projectId ? state.snapshot : null;
}

function bodyNodes(blocks: readonly Block[], loading: boolean, blocked: string | null): Node[] {
  if (loading) {
    return [el('p', { class: 'muted' }, 'Loading features…')];
  }
  const problem = features.list.data?.settings.problem ?? null;
  return [
    blocked === null ? null : unsupported(blocked),
    problem === null ? null : el('p', { class: 'feature-problem' }, `A run cannot start yet: ${problem.message} `, mono(problem.code, 'muted')),
    el('section', { class: 'board-blocks', 'aria-label': 'Where every feature is' }, ...blocks.map(blockEl)),
  ].filter((node) => node !== null);
}

interface Slots {
  readonly lead: HTMLElement;
  readonly board: Region;
}

function problemOf(): unknown {
  return features.list.data?.settings.problem ?? null;
}

function drawBoard(slots: Slots, state: State, projectId: string, blockedMessage: string | null): void {
  const view = viewOf(state, projectId);
  const { error, data } = features.list;
  const blocked = blockedMessage !== null;
  if (error !== null && !blocked) {
    slots.lead.replaceChildren();
    slots.board.set(['error', error], () => [el('p', { class: 'file-error' }, `${error.message} `, mono(error.code, 'muted'))]);
    return;
  }
  const loading = view === null || (data === null && !blocked);
  const input = view === null || loading ? null : inputOf(projectId, view);
  slots.lead.replaceChildren(input === null ? '' : boardLead(input));
  const blocks = input === null ? [] : boardBlocks(input);
  slots.board.set([blocks, loading, blockedMessage, problemOf()], () => bodyNodes(blocks, loading, blockedMessage));
}

/** The Features view of a project: what to do next, and a board with a card for every feature, interview and the parts without a feature. */
export function createFeaturesView(): FeaturesView {
  const notice = new Region(el('div', { class: 'feature-notices' }));
  const idea = createNewIdea();
  const lead = el('span', { class: 'muted' });
  const title = el('h1', { class: 'view-title' }, 'Features');
  const board = new Region(el('div', { class: 'feature-board' }));
  const root = el('div', { class: 'view view-features', hidden: '' }, el('div', { class: 'view-head' }, title, lead), notice.root, idea.root, board.root);
  return {
    root,
    update(state) {
      const { route } = state;
      if (route.name !== 'project' || route.view !== 'features') {
        return;
      }
      const blockedMessage = features.list.error?.code === UNSUPPORTED ? features.list.error.message : null;
      idea.root.toggleAttribute('hidden', blockedMessage !== null);
      idea.update(route.projectId);
      notice.set(features.version, () => [noticeNode()].filter((node) => node !== null));
      drawBoard({ lead, board }, state, route.projectId, blockedMessage);
    },
  };
}
