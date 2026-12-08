import type { ConversationSummary } from '../../../src/api/conversation-contract.js';
import { startConversation } from '../conversation-controller.js';
import { conversations } from '../conversation-store.js';
import { el, mono } from '../dom.js';
import { redraw } from '../features-controller.js';
import { flagOf, setFlag } from '../features-store.js';
import { Region } from '../region.js';
import type { FeatureStepName } from '../routes.js';
import { rowEl } from './conversations-section.js';

/** Where the conversations belong: one step of a feature, or no feature at all. */
export interface ConversationScope {
  readonly projectId: string;
  readonly feature: string | null;
  readonly step: FeatureStepName | null;
}

export function conversationsOf(list: readonly ConversationSummary[] | null, scope: Pick<ConversationScope, 'feature' | 'step'>): ConversationSummary[] {
  return (list ?? []).filter((conversation) => (scope.feature === null ? conversation.feature === null : conversation.feature === scope.feature && conversation.step === scope.step));
}

function flagKey(scope: ConversationScope): string {
  return `conversations:${scope.feature ?? '-'}:${scope.step ?? '-'}`;
}

export interface StepConversations {
  readonly root: HTMLElement;
  update(scope: ConversationScope): void;
}

const HINT = 'Talk this step through with the controlling agent. It runs on this machine with your permissions and can run shell commands.';

/** The button "Conversations in this step · 3" and, opened, the list of them with "New conversation". */
export function createStepConversations(): StepConversations {
  const toggle = el('button', { type: 'button', class: 'button', 'aria-expanded': 'false' });
  const body = new Region(el('div', { class: 'conv-body', 'aria-live': 'polite' }));
  const panel = el('div', { class: 'step-conversations card', hidden: '' });
  const make = el('button', { type: 'button', class: 'button' }, 'New conversation');
  panel.append(el('p', { class: 'muted conv-intro' }, HINT), el('p', {}, make), body.root);
  const root = el('div', { class: 'step-conversations-slot' }, toggle, panel);
  let scope: ConversationScope | undefined;
  toggle.addEventListener('click', () => {
    if (scope !== undefined) {
      setFlag(flagKey(scope), !flagOf(flagKey(scope)));
      redraw();
    }
  });
  make.addEventListener('click', () => {
    if (scope !== undefined) {
      void startConversation(scope.projectId, scope.feature === null || scope.step === null ? undefined : { feature: scope.feature, step: scope.step });
    }
  });
  return {
    root,
    update(next) {
      scope = next;
      const { list } = conversations;
      const mine = conversationsOf(list.projectId === next.projectId ? list.conversations : null, next);
      const open = flagOf(flagKey(next));
      toggle.setAttribute('aria-expanded', String(open));
      toggle.replaceChildren(next.feature === null ? 'Conversations without a feature' : 'Conversations in this step', ' · ', mono(String(mine.length)));
      panel.hidden = !open;
      make.disabled = list.creating;
      body.set([list.projectId, mine, list.error, list.conversations === null], () => {
        const nodes: Node[] = [];
        if (list.error !== null) {
          nodes.push(el('p', { class: 'file-error', role: 'alert' }, `${list.error.message} `, mono(list.error.code, 'muted')));
        }
        if (list.conversations === null) {
          nodes.push(el('p', { class: 'muted' }, 'Loading conversations…'));
        } else if (mine.length === 0) {
          nodes.push(el('p', { class: 'quiet' }, 'No conversations here yet.'));
        } else {
          nodes.push(el('ul', { class: 'conv-list' }, ...mine.map((conversation) => rowEl(next.projectId, conversation))));
        }
        return nodes;
      });
    },
  };
}
