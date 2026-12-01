import { formatElapsed } from './format.js';

const TICK_MS = 1000;

/** Rewrites every running-time label once a second from its own start time; nothing is fetched. */
export function startTicker(): void {
  window.setInterval(() => {
    const now = Date.now();
    for (const node of document.querySelectorAll('[data-since]')) {
      const started = Date.parse(node.getAttribute('data-since') ?? '');
      const text = formatElapsed(now - started);
      if (!Number.isNaN(started) && node.textContent !== text) {
        node.textContent = text;
      }
    }
  }, TICK_MS);
}
