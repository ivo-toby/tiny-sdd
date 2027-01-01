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
// completed run. A failed run qualifies only when its model call failed (a
// provider error or a request timeout); missing tools, sandbox and process
// failures leave no candidate worth continuing.
export const CONTINUABLE_OUTCOMES = Object.freeze(['timeout', 'tool_limit', 'no_progress', 'response_token_limit', 'stopped', 'raw_output_limit']);

export function isContinuableOutcome(outcome, failureCause) {
  return CONTINUABLE_OUTCOMES.includes(outcome) || (outcome === 'failed' && failureCause === 'model-call');
}

// Any outcome a revision can build on: completed, or continuable.
export function isBaseRunOutcome(outcome, failureCause) {
  return outcome === 'completed' || isContinuableOutcome(outcome, failureCause);
}

function shellWord(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:@%+=-]+$/u.test(text) ? text : `'${text.replace(/'/gu, "'\\''")}'`;
}

// Runs in a row that added nothing, newest first: the run itself, then the
// base and its ancestors. `baseRun.chain` lists the base and its ancestors
// oldest first; without a chain, `baseRun` is the one base.
function emptyStreak(changedPaths, baseRun) {
  const links = baseRun?.chain ? [...baseRun.chain].reverse() : baseRun ? [baseRun] : [];
  let streak = 0;
  for (const link of [{ paths: changedPaths }, ...links]) {
    if ((link.paths ?? []).length > 0) break;
    streak += 1;
  }
  return streak;
}

// The continue command for a run that stopped at a limit, or the reason a fresh
// start is needed. Null when the outcome is not one a run continues from. The
// command names the profile and project when the run was given them.
export function continuationFor({ outcome, failureCause = null, runId, taskId, worker, profile, project, scopeViolations = [], changedPaths = [], baseRun, testReviewBlocked = false }) {
  if (!isContinuableOutcome(outcome, failureCause)) return null;
  if (scopeViolations.length > 0) {
    return { continueWith: null, continueNote: 'the candidate has a scope violation, and a base run must be scope-clean' };
  }
  if ((changedPaths.length === 0) && (baseRun?.paths ?? []).length === 0) {
    return { continueWith: null, continueNote: 'the run changed no files, so there is nothing to continue from' };
  }
  if (testReviewBlocked) {
    return { continueWith: null, continueNote: 'the test review route blocks a worker start, so complete the strong review or inspect the retained failure first' };
  }
  const streak = emptyStreak(changedPaths, baseRun);
  if (streak >= 2) {
    return { continueWith: null, continueNote: `${streak} runs in a row changed no files, so the candidate has not moved; change the slice, context, worker or limit before a run continues from ${runId}` };
  }
  const command = [
    `tinysdd worker start --task ${shellWord(taskId)} --worker ${shellWord(worker)}`,
    ...(profile === undefined || profile === null ? [] : [`--profile ${shellWord(profile)}`]),
    ...(project === undefined || project === null ? [] : [`--project ${shellWord(project)}`]),
    `--base-run ${shellWord(runId)}`,
  ].join(' ');
  return {
    continueWith: command,
    ...(streak === 1 ? { continueNote: `the newest run changed no files (1 run in a row added nothing); the command continues from the chain's candidate` } : {}),
  };
}
