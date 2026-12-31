import { el } from '../dom.js';
import { atBottom, followStep } from '../run-rows.js';
import { bindUpwardScroll } from './follow-input.js';

export interface Follow {
  readonly jump: HTMLButtonElement;
  isFollowing(): boolean;
  /** Back to following, as when another run opens. */
  reset(): void;
  /** Applies the follow decision after rows were added: scrolls to the newest or offers the jump. */
  apply(added: number, rowCount: number): void;
}

function scrollToEnd(): void {
  window.scrollTo({ top: document.documentElement.scrollHeight });
}

/**
 * The page scrolls, not the list. Following is on while the reader is at the
 * bottom; scrolling up turns it off and shows "Jump to latest".
 */
export function bindFollow(root: HTMLElement, rowCount: () => number): Follow {
  const jump = el('button', { type: 'button', class: 'button primary run-jump' }, 'Jump to latest');
  jump.hidden = true;
  const state = { following: true };
  window.addEventListener(
    'scroll',
    () => {
      if (root.isConnected) {
        state.following = atBottom({ top: window.scrollY, height: window.innerHeight, content: document.documentElement.scrollHeight });
        jump.hidden = !followStep(state.following, 0, rowCount()).showJump;
      }
    },
    { passive: true },
  );
  jump.addEventListener('click', () => {
    state.following = true;
    jump.hidden = true;
    scrollToEnd();
  });
  bindUpwardScroll(window, () => {
    if (state.following) {
      state.following = false;
      jump.hidden = rowCount() === 0;
    }
  });
  return {
    jump,
    isFollowing: () => state.following,
    reset() {
      state.following = true;
    },
    apply(added, count) {
      const step = followStep(state.following, added, count);
      jump.hidden = !step.showJump;
      if (step.scrollToEnd) {
        scrollToEnd();
      }
    },
  };
}
