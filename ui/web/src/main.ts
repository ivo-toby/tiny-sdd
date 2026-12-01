import { applyRoute, closeTask, navigate, signIn, signOut, start } from './controller.js';
import { installHelpDismiss } from './help.js';
import { reconnectRun } from './run-controller.js';
import { parseRoute } from './routes.js';
import { mountApp } from './render/app.js';
import { notify, state, subscribe } from './store.js';
import { initTheme, toggleTheme } from './theme.js';
import { startTicker } from './tick.js';

function isPlainLeftClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** A plain left click on a link of this page moves without a reload. */
function isInternalClick(event: MouseEvent): HTMLAnchorElement | undefined {
  const link = event.target instanceof Element ? event.target.closest('a') : null;
  const internal = link !== null && link.origin === window.location.origin && link.getAttribute('target') === null && link.hash === '';
  return internal && isPlainLeftClick(event) ? link : undefined;
}

function boot(): void {
  initTheme();
  installHelpDismiss();
  const root = document.body;
  const app = mountApp(root, {
    navigate,
    closeTask,
    signIn,
    reconnectRun,
    signOut: () => void signOut(),
    toggleTheme: () => {
      toggleTheme();
      notify();
    },
  });
  subscribe(() => {
    app.update(state);
  });
  document.addEventListener('click', (event) => {
    const link = isInternalClick(event);
    if (link !== undefined) {
      event.preventDefault();
      navigate(link.pathname);
    }
  });
  window.addEventListener('popstate', () => {
    applyRoute(parseRoute(window.location.pathname));
  });
  startTicker();
  notify();
  void start();
}

boot();
