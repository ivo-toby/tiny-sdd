/**
 * Calls `onUp` as soon as the reader starts a gesture that scrolls up. On touch screens the scroll
 * event can arrive after the next row is added; waiting for it would let auto-follow snap the view back.
 */
export function bindUpwardScroll(target: EventTarget, onUp: () => void): void {
  let lastY: number | null = null;
  target.addEventListener(
    'touchstart',
    (event) => {
      const touch = event instanceof TouchEvent ? event.touches[0] : undefined;
      lastY = touch?.clientY ?? null;
    },
    { passive: true },
  );
  target.addEventListener(
    'touchmove',
    (event) => {
      const touch = event instanceof TouchEvent ? event.touches[0] : undefined;
      const y = touch?.clientY;
      if (y === undefined) {
        return;
      }
      if (lastY !== null && y > lastY) {
        onUp();
      }
      lastY = y;
    },
    { passive: true },
  );
  target.addEventListener(
    'touchend',
    () => {
      lastY = null;
    },
    { passive: true },
  );
  target.addEventListener(
    'touchcancel',
    () => {
      lastY = null;
    },
    { passive: true },
  );
  target.addEventListener(
    'wheel',
    (event) => {
      if (event instanceof WheelEvent && event.deltaY < 0) {
        onUp();
      }
    },
    { passive: true },
  );
}
