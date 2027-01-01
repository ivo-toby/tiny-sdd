// Worker result outcomes. Only "completed" can feed a revision base; every
// other outcome is reported as a failed launch, with its evidence retained.
//
// raw_output_limit: TinySDD's cap on captured Pi event bytes was reached.
// response_token_limit: one model response stopped at its output-token cap
// (assistant stopReason "length"/"max_tokens").
// no_progress: no write/edit tool call before the configured firstWriteMs.
// stopped: the operator stopped the run (`worker stop`); evidence is finalized as usual.
export const WORKER_OUTCOMES = Object.freeze(['completed', 'failed', 'timeout', 'tool_limit', 'raw_output_limit', 'response_token_limit', 'no_progress', 'stopped']);
export const FAILED_WORKER_OUTCOMES = Object.freeze(WORKER_OUTCOMES.filter((outcome) => outcome !== 'completed'));

export function isFailedWorkerOutcome(outcome) {
  return FAILED_WORKER_OUTCOMES.includes(outcome);
}

// Outcomes a run can continue from with `worker start --base-run` (#299): its
// retained candidate becomes the next run's starting point. Applying still needs a
// completed run.
export const CONTINUABLE_OUTCOMES = Object.freeze(['timeout', 'tool_limit', 'no_progress', 'response_token_limit', 'stopped']);

function shellWord(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:@%+=-]+$/u.test(text) ? text : `'${text.replace(/'/gu, "'\\''")}'`;
}

// The continue command for a run that stopped at a limit, or the reason a fresh
// start is needed. Null when the outcome is not one a run continues from.
export function continuationFor({ outcome, runId, taskId, worker, scopeViolations = [], changedPaths = [] }) {
  if (!CONTINUABLE_OUTCOMES.includes(outcome)) return null;
  if (scopeViolations.length > 0) {
    return { continueWith: null, continueNote: 'the candidate has a scope violation, and a base run must be scope-clean' };
  }
  if (changedPaths.length === 0) {
    return { continueWith: null, continueNote: 'the run changed no files, so there is nothing to continue from' };
  }
  return { continueWith: `tinysdd worker start --task ${shellWord(taskId)} --worker ${shellWord(worker)} --base-run ${shellWord(runId)}` };
}
