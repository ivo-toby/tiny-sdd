import type { Failure } from './api.js';
import { lost, refreshProject } from './controller.js';
import * as reviewApi from './review-api.js';
import { notify } from './store.js';

/** What the Review loop section shows besides the data: the last refusal, and whether a call is running. */
export interface ReviewUi {
  notice: string | null;
  busy: boolean;
  /** Counts changes the section must redraw for. */
  version: number;
}

export const reviewUi: ReviewUi = { notice: null, busy: false, version: 0 };

function changed(): void {
  reviewUi.version += 1;
  notify();
}

function describe(error: Failure): string {
  return error.cli === undefined ? `${error.message} (${error.code})` : `${error.cli.message} (${error.cli.code})`;
}

async function run(call: () => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: Failure }>): Promise<void> {
  reviewUi.busy = true;
  reviewUi.notice = null;
  changed();
  const reply = await call();
  reviewUi.busy = false;
  if (!reply.ok && !lost(reply.error)) {
    reviewUi.notice = describe(reply.error);
  }
  changed();
  if (reply.ok) {
    refreshProject();
  }
}

export function stopLoop(projectId: string, taskId: string): Promise<void> {
  return run(() => reviewApi.stopReview(projectId, taskId));
}

export function reviewRun(projectId: string, taskId: string, runId: string): Promise<void> {
  return run(() => reviewApi.startReview(projectId, taskId, runId));
}

export function dismissReviewNotice(): void {
  reviewUi.notice = null;
  changed();
}
