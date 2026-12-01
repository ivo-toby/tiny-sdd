import { replaceKeepingFocus } from './dom.js';

/** Rebuilds a container only when the data it shows changed; focus on a keyed element survives. */
export class Region {
  private last: string | undefined;

  constructor(readonly root: HTMLElement) {}

  set(key: unknown, build: () => Node[]): void {
    const next = JSON.stringify(key);
    if (next !== this.last) {
      this.last = next;
      replaceKeepingFocus(this.root, ...build());
    }
  }

  /** Forgets what was shown, so the next `set` rebuilds. */
  reset(): void {
    this.last = undefined;
  }
}
