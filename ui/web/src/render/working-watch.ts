import { reviewStreamUrl } from '../review-api.js';
import { nowOfRow, type Watch } from '../working-model.js';
import { createLiveRegistry, liveKey } from './review-live.js';
import { openRunWatch } from './working-run.js';

/** The transcript of what a model does, to put in a box; closing it ends its stream. */
export interface Transcript {
  readonly root: HTMLElement;
  close(): void;
}

/** Opens the stream of a worker's run or of a reviewer's round; `onNow` gets the line of what happens now. */
export function openTranscript(projectId: string, taskId: string, watch: Watch, onNow: (text: string | null) => void): Transcript {
  if (watch.kind === 'run') {
    const run = openRunWatch(projectId, watch.runId, (row) => {
      onNow(nowOfRow(row));
    });
    return {
      root: run.root,
      close: () => {
        run.close();
      },
    };
  }
  const registry = createLiveRegistry();
  const root = registry.node(liveKey(projectId, taskId, watch.round), {
    who: 'reviewer',
    url: (after) => reviewStreamUrl(projectId, taskId, watch.round, after),
    onNow: (text) => {
      onNow(text);
    },
  });
  return {
    root,
    close: () => {
      registry.keep(new Set());
    },
  };
}
