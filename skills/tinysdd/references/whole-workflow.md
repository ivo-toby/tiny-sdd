# Whole workflow: from idea to accepted feature

This is the normal route for a feature: a brief, a design and slices. The slices
are built one at a time, then the feature is accepted as a whole. For one small
change, use the [small-change path](../SKILL.md#which-route).

Each step names who runs its command. **Agent** works for the operator.
**Operator** is the person who decides. For one command's flags, run
`tinysdd <command> <sub> --help`, or see [cli-workflow.md](cli-workflow.md).

## Who does what

- **Operator**: answers the interview, chooses the worker, approves each
  document and task, says go for each worker start, and decides on apply,
  accept and feature acceptance.
- **Agent**: interviews, writes documents, runs the reviews and the allowed
  commands, and reports.
- **Reviewer**: a different model, or a fresh subagent that did not write the
  work. It only reads. See [Review rounds](#review-rounds).
- **Worker**: the small model that implements one slice in a disposable copy.
  Its output is never acceptance evidence.

The CLI records decisions and does not judge quality. A review is never an approval.

## Approvals

The agent runs an approval only after the operator says yes to that exact item:
a document at the digest shown, or a task. The same holds for an apply, an accept,
a skip, a confirm and a feature acceptance. Earlier or general consent does not count.

## Staleness

An approval binds the exact bytes approved; a changed bound file makes an approved
task `stale_approval`. An accepted slice stays accepted only when a sibling's
`brief.md`, `slice.json`, `checks.json` or `context.json` changed, or when the
operator confirmed a changed shared document (`change.json`, `proposal.md`,
`design.md`, `feature-checks.json`, `deltas/NAME.json`). Any other bound change
makes it `stale`, and its dependents `blocked`. Keep each slice's brief, context and checks in its own folder (advice);
`change validate` refuses a new slice only when one sits in another slice's folder or in `deltas/`.

## Steps

### 0. Setup

1. Operator: install TinySDD once for this machine with `tinysdd setup`. The
   [setup skill](../assets/setup/SKILL.md) explains it. If it is done, skip it.
2. Agent: run the constitution check in
   [SKILL.md](../SKILL.md#constitution-entry-check) before the interview.
3. Operator chooses the worker: a name, a provider and a model.
4. Agent: `tinysdd init --worker NAME --provider ID --model ID`. It creates
   `.tinysdd/config.json`. If init warns that no profile matches the model, tell
   the operator and propose a profile (its ID and any values). Only on the
   operator's yes, run `tinysdd profiles new --route MODEL`, then `tinysdd worker
   set --worker NAME --profile ID`.
5. Agent: `tinysdd config validate`, then `tinysdd --json config show --worker NAME`.
   Show the provider, the model and the profile to the operator.

### a. Interview

Agent: ask the operator about the feature, one question per turn.

- If the operator already has a brief, use it as `proposal.md` and go to step b.
- Search the repository before you ask. Do not ask what the code can answer.
- Give two to four real alternatives, each a full answer. Add "You decide and
  write it down" as an option.
- Ask at most 8 questions by default. The operator can also end the questions
  with "enough, write the brief".
- Put the points that are still open under "Open questions" in the brief. Write
  the operator's "you decide" answers as decisions.

### b. Brief

1. Agent: `tinysdd change new --id ID --title "TITLE"`. It creates
   `changes/ID/change.json` and `changes/ID/title.txt`. The ID uses lowercase
   letters, digits, `-` and `_`.
2. Agent: write `changes/ID/proposal.md` from the
   [proposal template](../assets/harness/claude/tinysdd-frontier/templates/proposal.md).
   Keep the optional "For the operator" section and the open questions.
3. Agent: run review rounds on the brief (see [Review rounds](#review-rounds)).
   Each report goes to `docs/reviews/ID/brief-round-N.md`.
4. Agent: show the operator the document, the open findings and the digest. The
   digest is `data.documents.brief.digest` in `tinysdd --json change status --id ID`.
5. Operator says yes. Agent: `tinysdd change approve --id ID --doc brief --by
   OPERATOR --digest DIGEST`.

### c. Research

Research is needed for facts that the design or the slices must cite: source
lines, callers, dependency versions or lint rules. If it is not needed, write
one sentence that says why.

1. Agent: collect each fact with its exact path and line range. Mark what you
   cannot establish as UNKNOWN. Write the facts to
   `changes/ID/research.md`. If research is not needed, write `Research skipped:
   REASON.` in that file. The slice contexts cite its lines.
2. Agent: show the operator the UNKNOWN items. Research has no approval of its
   own. The design and the slices are approved instead.

### d. Design

1. Agent: write `changes/ID/design.md` from the
   [design template](../assets/harness/claude/tinysdd-frontier/templates/design.md).
   Write `changes/ID/feature-checks.json` from the
   [feature-checks template](../assets/harness/claude/tinysdd-frontier/templates/feature-checks.json).
   Each `argv` is an array, not a shell string. It names a real test file.
2. Agent: write the protected feature tests that `feature-checks.json` names.
   They enter through a real entrypoint and fail until the feature is wired.
   The operator sees them with the slices.
3. Agent: run review rounds on the design. Each report goes to
   `docs/reviews/ID/design-round-N.md`.
4. Agent: show the operator the document, the open findings and the digest. The
   digest is `data.documents.design.digest` in `tinysdd --json change status --id ID`.
5. Operator says yes. Agent: `tinysdd change approve --id ID --doc design --by
   OPERATOR --digest DIGEST`.

**Skip.** For a small change, the operator can say skip. Agent: `tinysdd change
skip --id ID --doc design --by OPERATOR --reason "TEXT"`. The brief must be
approved first. No file is removed. `design.md` still holds one sentence, such as
`No design beyond the approved brief.`, and the feature tests from step 2 stay.

### e. Slices

1. Agent: write `changes/ID/change.json` from the
   [change template](../assets/harness/claude/tinysdd-frontier/templates/change.json).
   Write each delta in `changes/ID/deltas/` from the
   [delta template](../assets/harness/claude/tinysdd-frontier/templates/delta.json).
   For each slice, write the folder `changes/ID/slices/DIR/`. It holds
   `slice.json` from the [slice template](../assets/harness/claude/tinysdd-frontier/templates/slice.json),
   `brief.md` from the [slice brief template](../assets/harness/claude/tinysdd-frontier/templates/slice-brief.md),
   `context.json` from the [context template](../assets/harness/claude/tinysdd-frontier/templates/context.json)
   and `checks.json` from the [checks template](../assets/harness/claude/tinysdd-frontier/templates/checks.json).
   The brief must have the sections "Slice test review contract" and "Approved
   slice requirements". Replace every example value. Do not add keys. Every path
   must exist, so write the feature tests (step d.2) and the cited spec files
   first. Requirement IDs are lowercase slugs, such as `greet-rejects-empty`.
   Each interface in a `testReview` must also be listed in the slice's
   `interfaces` and cited in its `context.json`. In a delta, `spec` names the
   spec file. Use `baseSha256: null` only for a spec file that does not exist
   yet. For an existing spec file, use its digest from `sha256sum specs/NAME.md`.
2. Agent: run review rounds on the slices. Each report goes to
   `docs/reviews/ID/slices-round-N.md`. The reviewer checks that each slice fits
   the worker, that its checks pass alone, and that the dependencies are right.
3. Agent: `tinysdd change validate --change changes/ID/change.json --ready`. Fix
   the errors until it prints `ready`. Treat other warnings as feedback.
   A `CITED_FILE_MODIFIED_BY_SLICE` warning is a question, not a blocker. Resolve
   it in one of three ways. Cite only lines that the later slice does not edit.
   The warning stays, because it compares file paths. Check that no cited line
   will be edited. Or cite the contract file instead. Or combine the two slices.
   Only if none of these is possible does the operator decide.
4. Agent: show the operator the slices, the open findings and the digest. The
   digest is `data.documents.slices.digest` in `tinysdd --json change status --id ID`.
5. Operator says yes. Agent: `tinysdd change approve --id ID --doc slices --by
   OPERATOR --digest DIGEST`.
6. Agent: `tinysdd change register --id ID`. It creates one unapproved task per
   slice, dependencies first, and copies the brief, context and checks to
   `.tinysdd/tasks/`.

**After registration.** A re-cut of the slices reaches the registered tasks
through `change register`, with one confirmation; `task update` stays the route
for one task.

1. Agent: `tinysdd --json change register --id ID` (no `--update`) registers new
   slices and lists each registered task that differs from the approved slices,
   with its fields, the two paths of a changed brief, context or checks, and the
   digest. Changed bytes alone are not listed; `task approve` binds them. Accepted tasks and tasks with a running launch are listed, not renewed.
2. Operator says yes to the list. Agent: `tinysdd change register --id ID --update
   --by OPERATOR --reason TEXT --digest DIGEST`. It renews the listed open tasks in
   one action (none is renewed if one is invalid). A renewed task loses its approval.
3. As the [staleness rule](#staleness) requires: approve the changed documents
   (brief, design, slices), and when `change status` lists accepted slices waiting
   for a confirmation, `tinysdd change confirm --id ID --by OPERATOR --digest DIGEST`.
4. Each renewed or new slice, in dependency order, on the operator's yes:
   `tinysdd task approve --id SLICE --by OPERATOR --reason TEXT`. An accepted
   slice approved again needs `task review` before it counts again.

Check the result with `tinysdd status --feature ID`. An old verification can
still say `stale: approval`. Only the task state counts.

### f. Each slice

Run the slices in dependency order. `tinysdd next` and `tinysdd status --feature
ID` show the next one.

1. Operator says yes to the task. Agent: `tinysdd task approve --id SLICE --by
   OPERATOR --reason "TEXT"`. A task whose dependency is not accepted is refused
   with `PREREQUISITES_NOT_ACCEPTED`. Approve a dependent slice only after its
   dependency is accepted.
2. The operator chooses the worker and says go. Agent: show `tinysdd --json
   config show --worker NAME`. Then run `tinysdd worker start --task SLICE
   --worker NAME`. It prints a launch id. Always pass `--worker`, so the run
   cannot change the worker. Without the operator's go-ahead, do not start. If
   `worker start` refuses, for example with `WORKER_PREFLIGHT_FAILED`, no launch
   exists. Report the error code and stop.
3. Agent: poll `tinysdd worker status --id LAUNCH_ID` while `data.status` is
   `running` or `stopping`. Stop at `finished` or `interrupted`. An `interrupted`
   launch gives no result: read its events and run folder, and report.
4. On `finished`, read `data.result`. `data.result.ok` is true or false. The run
   id is `data.result.data.runId`.
   - With no `runId`, no run was kept. Report `data.result.error.code` and the
     message. Stop.
   - With `WORKER_SCOPE_VIOLATION`, the run changed protected or input paths. Report
     the paths in `data.result.error.details.scopeViolations`. Do not review,
     apply or revise the run.
5. Agent: read the run's events: `tinysdd --json worker events --run RUN_ID`.
6. If the outcome is not `completed`, go to [Adapting to the worker](#adapting-to-the-worker).
7. If the outcome is `completed`, run review rounds on the candidate in
   `.tinysdd/runs/RUN_ID/workspace-after/`. Do not run the candidate's code in your
   own shell. `task verify` is the only runner.
8. When no P0 to P2 finding is open and the review did not fail, agent: `tinysdd
   task verify --id SLICE --run RUN_ID`. It runs each approved entry of
   `checks.json` on the candidate in the host runner and records the result. It
   never applies or accepts. If an entry fails, the command exits 1 with
   `VERIFY_CHECKS_FAILED`. Stop and report the failing entry. The operator
   decides on a revision (see [Review rounds](#review-rounds)). A finding that
   `--exclude` resolves (step 9) is not open, except a P0.
9. Operator says yes to accept. Agent: `tinysdd task apply --id SLICE --run RUN_ID
   --by OPERATOR`, then `tinysdd task review --id SLICE --verdict accepted
   --evidence PATH --by OPERATOR`. Apply first, because acceptance binds the files
   in the project. Add `--exclude PATH` to `task apply` for an extra path that the
   operator rejects, or for a path under `docs/reviews/`, which
   apply refuses (`APPLY_REVIEW_PATH`). Evidence is a project file, such as the last review report.
10. Go to the next slice.

### g. Feature acceptance

When every slice is accepted, the operator says yes. Agent: `tinysdd feature
accept --feature ID --by OPERATOR --reason "TEXT"`.

- It is refused with `FEATURE_NOT_ACCEPTED` while a task of the feature is not accepted.
- It is refused with `FEATURE_INTEGRATION_CONFIG` while `.tinysdd/config.json`
  has no `featureIntegration` key. That check is separate from `feature-checks.json`.
- No command adds that key. On the operator's decision, the agent adds it, using
  the [fragment template](../assets/harness/claude/tinysdd-frontier/templates/feature-integration.json).
  It replaces the example paths with the feature's test file and entrypoint. Then
  it runs `tinysdd config validate`.

## Review rounds

Use these rounds for a document (brief, design or slices) and for a worker's
candidate.

**Who reviews.** Use a different model. If this session cannot run one, use a
fresh subagent that did not write the work. The reviewer is read-only. Its
message names the change or task, the document or run id, the file paths and the
earlier findings. For a candidate, the paths include `.tinysdd/tasks/SLICE.md`,
`.tinysdd/tasks/SLICE.context.json` and `.tinysdd/tasks/SLICE.checks.json`. If no
reviewer is available, label the review **self-review** in the evidence and in the
report to the operator.

**Prompts.** For a document, use [document-review.md](../assets/review/document-review.md).
For a candidate, use [candidate-review.md](../assets/review/candidate-review.md).
The reviewer ends with its JSON block.

**Classes.** P0 wrong or unsafe. P1 serious defect. P2 a real problem to fix
before acceptance. P3 minor. P4 nit.

**When a round starts.** A round starts for an open P0, P1 or P2 finding. P3 and
P4 findings do not start a round.

**One round for all.** All open P0 to P2 findings go back together, in one round.
The writer or the worker receives the whole report as evidence. So list P3 and P4
findings and new remarks in their own section, marked "do not fix".

**Limit.** Three rounds by default. After the third round, stop and show the
operator the open findings. The operator decides.

**After a revision.** The reviewer checks the earlier findings: fixed, or still
there. It also checks whether the fix broke something near it. A new P0 or P1
remark goes to the operator first. It starts a round only after the operator
says so. A new P2 remark joins the next round.

**Failed review.** A review that is unreadable, cut off or has no final JSON block
fails, and is never clean. Run it again, or report the failure.

**Documents.** The writer revises the file. The agent shows the operator the
result and the open findings. The operator approves the document.

**Candidates.** A round on a worker's candidate goes like this:

1. The reviewer reads the candidate, the brief, the context and the checks. The
   worker's own check results are feedback, not proof. Review the whole lineage:
   every path in `changedPaths` of this run and in `baseRun.paths`, including the
   runs in `baseRun.chain`. Extra files are applied too. A candidate that touches
   `docs/reviews/` or `.tinysdd/` is a P0. It always goes to the operator.
   `--exclude` alone never resolves it.
2. Agent: write the report to `docs/reviews/TASK/round-N.md`. Name each path in
   `fileScope.extraPaths` in the report.
3. If the verdict is a revision, the operator decides. Agent: `tinysdd task review
   --id TASK --verdict revision --evidence docs/reviews/TASK/round-N.md --by LABEL`.
   The report becomes the evidence that the next worker run gets.
4. Agent: `tinysdd worker start --task TASK --worker NAME --base-run RUN_ID`.
   NAME, the profile and the limits must be those of the run being revised.
   Anything else is a new operator decision. The base run must be `completed`
   or a continuable outcome (`timeout`, `tool_limit`, `no_progress`, `response_token_limit`, `stopped`, `raw_output_limit`), or a `failed` run whose model call failed, with no scope violation.
5. Repeat from step 1 on the new run. Stop at the round limit.

**Delegation for candidate revisions.** Steps 3 and 4 change the task's state, so
they need the operator's delegation. Ask once per feature. State the scope (the
feature and its tasks) and the maximum number of rounds. Write the delegation to
`docs/reviews/FEATURE/delegation.md` with the date and the operator's name. Use the
`--by` label `AGENT, delegated by OPERATOR`.

The delegation covers only `task review --verdict revision` and `worker start
--base-run` on the listed tasks, up to the stated number of rounds, with the
same worker, profile and limits. It does not cover:

- `--escalated-from`, `worker set`, `profiles new` and `profiles import`.
- `change approve`, `change skip`, `task approve` and `task update`.
- `task apply`, an `accepted` or `blocked` verdict, and `feature accept`.
- The first start of a task. The operator says go for that.

## Adapting to the worker

No fixed size limit applies to a slice. What is too large depends on the worker.
Compare a slice with earlier runs of the same worker in this project.

**Before a start.** Read the earlier runs of the chosen worker in
`.tinysdd/runs/worker-*/result.json`: the `outcome`, `model`,
`workerSelection.workerName`, `taskShape` (slice size) and `limitDetails`.

**After a run that did not complete.** Find the cause before you start again.
Read `tinysdd --json worker events --run RUN_ID`, the run folder's `result.json`
and `stderr.txt`, and `candidateState`, which shows which allowed paths changed.

**Never repeat the same start unchanged.** A start with the same worker, the same
limits and the same slice, after a failure, is not a next step.

| Outcome | Cause in the evidence | Next step to propose |
| --- | --- | --- |
| `timeout` | The run used its time limit (`limitDetails.timeoutMs`). | If it changed files and is scope-clean, continue with the `continueWith` command (`--base-run`). Or split the slice. Or the operator raises the time limit with `worker set --timeout-ms`. |
| `tool_limit` | The run used its tool calls (`limitDetails.maxToolCalls`). | If it changed files and is scope-clean, continue with `continueWith`. Or split the slice. Or the operator raises the limit with `worker set --max-tool-calls`. |
| `response_token_limit` | One model response hit its output cap (`limitDetails`). | If it changed files and is scope-clean, continue with `continueWith`. Or split the slice, so each response is shorter. Or the operator picks a profile with a larger output cap (`profiles new --max-tokens`, then `worker set --profile`). |
| `raw_output_limit` | The captured output reached TinySDD's cap. | If it changed files and is scope-clean, continue with `continueWith`. Or split the slice or narrow the context. No setting raises this cap. |
| `no_progress` | No write call came before the first-write limit (`reason` `first-write`), the run was silent for `idleMs` (`reason` `idle`), or it repeated one call 12 times (`reason` `repetition`). | Make the brief say exactly what to edit first. Or narrow the context. If it changed files and is scope-clean, continue with `continueWith`; do not continue unchanged twice in a row without new changes. Or the operator raises `--idle-ms`. |
| `failed` | The model run or its process failed. | If the result has `continueWith`, propose to continue from it first. Otherwise read `stderr.txt` and the events: if the worker is the cause, propose a stronger worker; if the environment is the cause, fix it, then start again. |
| `stopped` | The operator stopped the run. | If the result has `continueWith`, propose to continue from it first. Otherwise ask the operator whether to start again. |

Also check `scopeViolations` and `candidateState`. A change outside the allowed files
means the brief must name the files, or the slice must be split. A failed run can
suggest a worker, but that is only a suggestion: use it with `worker start
--escalated-from RUN_ID` after the operator picks the worker.

**What you say to the operator.** Give the evidence in two or three lines: the
worker, the slice size, the outcome and what the evidence shows. Then give one
recommended step from the table, and say why it fits the cause.

**What stays the operator's.** The worker, the limits, the profile and the slice
shape are the operator's decisions. Do not change one on your own, or fall back to
another model, without the operator's decision. Report every change.
