import { atBottom } from '../run-rows.js';
import { bindUpwardScroll } from './follow-input.js';

/**
 * A box with its own scrollbar that follows the newest line while the reader is at the bottom of it.
 * Lines that arrive are seen by a MutationObserver, so the box needs no knowledge of what fills it.
 * Returns a function that stops watching.
 */
export function followBox(box: HTMLElement): () => void {
  let following = true;
  const toEnd = (): void => {
    box.scrollTo({ top: box.scrollHeight });
  };
  box.addEventListener('scroll', () => {
    if (box.clientHeight > 0) {
      following = atBottom({ top: box.scrollTop, height: box.clientHeight, content: box.scrollHeight });
    }
  });
  bindUpwardScroll(box, () => {
    following = false;
  });
  const observer = new MutationObserver(() => {
    if (following) {
      toEnd();
    }
  });
  observer.observe(box, { childList: true, subtree: true, characterData: true });
  // A box that was closed has no height: when it opens it goes to the end if it was following.
  box.closest('details')?.addEventListener('toggle', () => {
    if (following) {
      toEnd();
    }
  });
  return () => {
    observer.disconnect();
  };
}
