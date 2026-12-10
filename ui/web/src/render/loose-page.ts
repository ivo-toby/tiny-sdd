import type { ProjectSnapshotData } from '../../../src/api/contract.js';
import { changesPath } from '../diff/paths.js';
import { runOfTask } from '../diff/subject.js';
import { el } from '../dom.js';
import { featureParts, partsSentence, scopedView } from '../feature-parts.js';
import { conversationsOf } from './step-conversations.js';
import { conversations } from '../conversation-store.js';
import { plural } from '../format.js';
import { plainTitle } from '../card-spec.js';
import { Region } from '../region.js';
import type { State } from '../store.js';
import { createPartsSection } from './parts-section.js';
import { createStepConversations } from './step-conversations.js';

export interface LoosePage {
  readonly root: HTMLElement;
  update(state: State): void;
}

function changeLinks(snapshot: ProjectSnapshotData): Node[] {
  const rows = scopedView(snapshot, null).tasks.flatMap((task) => {
    const run = runOfTask(task);
    return run === null ? [] : [el('li', {}, el('a', { class: 'button', href: changesPath(snapshot.id, { kind: 'task', id: task.id }) }, `Changes of ${plainTitle(task.title, task.id) ?? task.id}`))];
  });
  return rows.length === 0 ? [el('p', { class: 'quiet changes-none' }, 'No changes yet: a part shows its changes once its run is applied.')] : [el('ul', { class: 'feature-changes-list' }, ...rows)];
}

/** The tasks, conversations and changes that belong to no feature: the content of step 5 for them, so nothing disappears from the page. */
export function createLoosePage(): LoosePage {
  const head = new Region(el('header', { class: 'feature-head view-head' }));
  const parts = createPartsSection();
  const changes = new Region(el('div', { class: 'step-changes' }));
  const conversationsSlot = createStepConversations();
  const root = el('section', { class: 'view view-loose', hidden: '' }, head.root, parts.root, el('div', { class: 'step-actions' }, changes.root), conversationsSlot.root);
  return {
    root,
    update(state) {
      const { route, snapshot } = state;
      root.hidden = route.name !== 'loose';
      if (route.name !== 'loose') {
        parts.leave();
        return;
      }
      if (snapshot?.id !== route.projectId) {
        head.set(['loading'], () => [el('h1', { class: 'view-title' }, 'Without a feature')]);
        return;
      }
      const summary = featureParts(snapshot, null);
      const talks = conversationsOf(conversations.list.projectId === route.projectId ? conversations.list.conversations : null, { feature: null, step: null }).length;
      head.set([summary, talks], () => [
        el('h1', { class: 'view-title' }, 'Without a feature'),
        el('span', { class: 'phase-badge phase-build mono' }, 'BUILD'),
        el('span', { class: 'muted feature-status' }, [plural(summary.total, 'part'), plural(talks, 'conversation'), partsSentence(summary)].filter((piece) => piece !== null).join(' · ')),
      ]);
      parts.update(snapshot, null);
      changes.set(scopedView(snapshot, null).tasks.map((task) => [task.id, task.title, runOfTask(task)]), () => changeLinks(snapshot));
      conversationsSlot.update({ projectId: route.projectId, feature: null, step: null });
    },
  };
}
