import type { InterviewView } from '../../../src/api/interview-contract.js';
import { el } from '../dom.js';
import { PHASE_LABEL } from '../feature-steps.js';
import { features } from '../features-store.js';
import { headline } from '../interview-model.js';
import type { ProjectView } from '../model.js';
import { Region } from '../region.js';
import { viewPath } from '../routes.js';
import type { State } from '../store.js';
import { noticeNode } from './feature-ui.js';
import { interviewCard, interviewsKey } from './interview-view.js';
import { ideaStatuses, stepBarEl } from './step-bar.js';

export interface IdeaPage {
  readonly root: HTMLElement;
  update(state: State): void;
}

function interviewOf(state: State, interviewId: string): InterviewView | undefined {
  const view: ProjectView | null = state.snapshot;
  return view?.documentLoop?.interviews.find((item) => item.id === interviewId);
}

/** An interview that has no feature yet: step 1 of its coming feature, with the question and the ways to answer it. */
export function createIdeaPage(): IdeaPage {
  const head = new Region(el('header', { class: 'feature-head view-head' }));
  const notices = new Region(el('div', { class: 'feature-notices' }));
  const bar = new Region(el('div', { class: 'step-bar-slot' }));
  const card = new Region(el('div', { class: 'interview-list' }));
  const root = el('section', { class: 'view view-idea', hidden: '' }, head.root, notices.root, bar.root, card.root);
  return {
    root,
    update(state) {
      const { route } = state;
      root.hidden = route.name !== 'idea';
      if (route.name !== 'idea') {
        return;
      }
      const interview = interviewOf(state, route.interview);
      const loaded = state.snapshot?.id === route.projectId;
      notices.set([features.version], () => [noticeNode()].filter((node) => node !== null));
      head.set([interview?.sentence, interview?.phase, loaded], () => [
        el('h1', { class: 'view-title' }, interview === undefined ? 'The idea' : headline(interview.sentence)),
        el('span', { class: 'phase-badge phase-product mono' }, PHASE_LABEL.product),
        el('span', { class: 'muted feature-status' }, interview === undefined ? '' : 'An interview: the questions come one at a time.'),
      ]);
      bar.set([interview === undefined], () => [stepBarEl({ projectId: route.projectId, feature: '', statuses: ideaStatuses(interview === undefined ? '' : 'questions'), shown: 'idea', current: 'idea' })]);
      card.set([interviewsKey(interview === undefined ? [] : [interview]), loaded, route.interview, features.version], () => {
        if (interview !== undefined) {
          return [interviewCard(interview)];
        }
        return loaded ? [el('div', { class: 'panel' }, el('p', {}, 'This idea is no longer an open interview: it became a feature, or it was discarded.'), el('p', {}, el('a', { href: viewPath(route.projectId, 'features') }, 'Back to the features')))] : [el('p', { class: 'muted' }, 'Loading the interview…')];
      });
    },
  };
}
