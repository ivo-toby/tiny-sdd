# Whole workflow: from idea to accepted feature

This is the normal route for a feature: a change with a brief, a design and
slices. The slices are built one at a time. Then the feature is accepted as a
whole. For one small change (one brief, one task), use the small-change path in
[SKILL.md](../SKILL.md#which-route).

Command flags are in [cli-workflow.md](cli-workflow.md). For one command, run
`tinysdd <command> <sub> --help`.

Each step says who runs its command. **Agent** is the agent working for the
operator. **Operator** is the person who decides.

## Who does what

- **Operator**: answers the interview, chooses the worker, approves each
  document and task, says go for each worker start, and decides on apply,
  accept and feature acceptance.
- **Agent**: interviews, writes documents, runs the reviews and the commands the
  operator allowed, and reports.
- **Reviewer**: a different model, or a fresh subagent that did not write the
  work. It only reads. See [Review rounds](#review-rounds).
- **Worker**: the small model that implements one slice in a disposable copy.
  Its output is never acceptance evidence.

The CLI records decisions and does not judge quality. A review is never an approval.

## Approvals

Only after the operator says yes to a document, at its digest, does the agent
run the approval command with the operator's name. The same holds for a task
approval, an apply, an accept and a feature acceptance. Earlier or general
consent does not count. Never approve, apply, accept or skip on your own.

## Staleness (today's behaviour)

An approval binds the exact bytes that were approved. Any edit under
`changes/ID/` that the plan lists makes every task of the change stale, accepted
ones too. Each one needs `task approve`. An accepted one also needs the
operator's acceptance again. `tinysdd status --feature ID` shows `stale_approval`.

## Steps

### 0. Setup

1. Operator: install TinySDD once for this machine with `tinysdd setup`. The
   [setup skill](../assets/setup/SKILL.md) explains it. If it is done, skip it.
2. Agent: run the constitution check in
   [SKILL.md](../SKILL.md#constitution-entry-check) before the interview.
3. Operator chooses the worker: a name, a provider and a model.
4. Agent: `tinysdd init --worker NAME --provider ID --model ID`. It creates
   `.tinysdd/config.json`. If init warns that no profile matches the model, run
   `tinysdd profiles new --route MODEL`. Then run `tinysdd worker set --worker NAME
   --profile ID`, with the ID that `profiles new` printed.
5. Agent: `tinysdd config validate`, then `tinysdd --json config show --worker NAME`.
   Show the provider, the model and the profile to the operator.

### a. Interview

Agent: ask the operator about the feature, one question per turn.

- If the operator already has a brief, use it as `proposal.md` and go to step b.
- Search the repository before you ask. Do not ask what the code can answer.
- Give two to four real alternatives, each a full answer. Add "You decide and
  write it down" as an option.
- Ask at most 8 questions by default. Stop when you know enough for a brief, or
  when the operator says "enough, write the brief".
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
4. Agent: show the operator the document, the open findings and the digest. The
   digest is `data.documents.brief.digest` in `tinysdd --json change status --id ID`.
5. Operator says yes. Agent: `tinysdd change approve --id ID --doc brief --by
   OPERATOR --digest DIGEST`.

### c. Research

Research is needed when the design or the slices depend on facts that must be
cited: source lines, callers, dependency versions or lint rules. If it is not
needed, write one sentence that says why.

1. Agent: collect each fact with its exact path and line range. Mark each fact
   that you cannot establish as UNKNOWN. Write the facts to
   `changes/ID/research.md`. If research is not needed, write `Research skipped:
   REASON.` in that file. No command reads the file. The slice contexts cite its lines.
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
3. Agent: run review rounds on the design.
4. Agent: show the operator the document, the open findings and the digest. The
   digest is `data.documents.design.digest` in `tinysdd --json change status --id ID`.
5. Operator says yes. Agent: `tinysdd change approve --id ID --doc design --by
   OPERATOR --digest DIGEST`.

**Skip.** For a small change, the operator can skip the design. Operator says
skip. Agent: `tinysdd change skip --id ID --doc design --by OPERATOR --reason
"TEXT"`. The brief must be approved first. The skip does not remove any file:
`design.md` still holds one sentence, such as `No design beyond the approved
brief.`, and `feature-checks.json` and the feature tests from step 2 still exist.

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
   must exist, so write the feature tests (step d.2) and the cited spec files first. Requirement IDs
   are lowercase slugs, such as `greet-rejects-empty`. Each interface in a
   `testReview` must also be listed in the slice's `interfaces`. In a delta,
   `spec` names the spec file. Use `baseSha256: null` only for a spec file that
   does not exist yet. For an existing spec file, use its digest from
   `sha256sum specs/NAME.md`.
2. Agent: run review rounds on the slices. The reviewer checks that each slice
   is small enough for the worker, that each check passes with only that slice,
   and that the dependencies are right.
3. Agent: `tinysdd change validate --change changes/ID/change.json --ready`. Fix
   the errors until it prints `ready`. Treat other warnings as feedback.
   A `CITED_FILE_MODIFIED_BY_SLICE` warning is a question, not a blocker. Resolve
   it in one of three ways. Cite only lines that the later slice does not edit.
   Or cite the contract file instead. Or combine the two slices. Only if none of
   these is possible does the operator decide.
4. Agent: show the operator the slices, the open findings and the digest. The
   digest is `data.documents.slices.digest` in `tinysdd --json change status --id ID`.
5. Operator says yes. Agent: `tinysdd change approve --id ID --doc slices --by
   OPERATOR --digest DIGEST`.
6. Agent: `tinysdd change register --id ID`. It creates one task per slice,
   dependencies first. It copies each brief, context and checks file to
   `.tinysdd/tasks/`. A task is not approved yet.

**After registration.** `change register` does not update a task that already
exists. To change a registered slice, the operator decides. Then the agent runs:

    tinysdd task update --id SLICE --by OPERATOR --reason "TEXT" --brief changes/ID/slices/DIR/brief.md

Add `--context`, `--checks`, `--allow`, `--protect`, `--preparation` or
`--depends-on` for each other changed input. Then approve again, as the
[staleness rule](#staleness-todays-behaviour) requires:

1. Operator says yes to the slices. Agent: read the new digest with `tinysdd
   --json change status --id ID`, then `tinysdd change approve --id ID --doc
   slices --by OPERATOR --digest DIGEST`.
2. Operator says yes to each changed task. Agent: `tinysdd task approve` for it (step f.1).

Check the result with `tinysdd status --feature ID`.

### f. Each slice

Run the slices in dependency order. `tinysdd next` and `tinysdd status --feature
ID` show the next one.

1. Operator says yes to the task. Agent: `tinysdd task approve --id SLICE --by
   OPERATOR --reason "TEXT"`. A task whose dependency is not accepted is refused
   with `PREREQUISITES_NOT_ACCEPTED`. Approve a dependent slice only after its
   dependency is accepted.
2. The operator chooses the worker and says go. Agent: show `tinysdd --json
   config show --worker NAME`. Then run `tinysdd worker start --task SLICE
   --worker NAME`. It prints a launch id. Always pass `--worker`, so that the run
   cannot change the worker. Without the operator's go-ahead, do not start. If
   `worker start` refuses, for example with `WORKER_PREFLIGHT_FAILED`, no launch
   exists. Report the error code and stop.
3. Agent: poll `tinysdd worker status --id LAUNCH_ID` while `data.status` is
   `running` or `stopping`. Stop when it is `finished` or `interrupted`. An
   `interrupted` launch gives no result. Read the events and the run folder, and
   report to the operator.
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
   task verify --id SLICE --run RUN_ID`. It runs the approved checks on the
   candidate in the host check runner and records the result. It never applies or
   accepts. If a check fails, the command exits 1 with `VERIFY_CHECKS_FAILED`.
   Stop and report the failing check. Record a revision only if the operator
   decides to (see [Review rounds](#review-rounds)).
9. Operator says yes to accept. Agent: `tinysdd task apply --id SLICE --run RUN_ID
   --by OPERATOR`, then `tinysdd task review --id SLICE --verdict accepted
   --evidence PATH --by OPERATOR`. Apply first, because acceptance binds the files
   in the project. Add `--exclude PATH` to `task apply` for an extra path that the
   operator rejects. The evidence is a file in the project, such as the last
   review report.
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

**Prompts.** For a document, use
[document-review.md](../assets/review/document-review.md). For a candidate, use
[candidate-review.md](../assets/review/candidate-review.md). The reviewer ends with
the JSON block that the prompt describes.

**Classes.** P0 wrong or unsafe. P1 serious defect. P2 a real problem to fix
before acceptance. P3 minor. P4 nit.

**When a round starts.** A round starts only when a P0, P1 or P2 finding is open.
P3 and P4 findings do not start a round.

**One round for all.** All open P0 to P2 findings go back together, in one round.
The writer or the worker receives the whole report as evidence. So list P3 and P4
findings and new remarks in their own section, marked "do not fix".

**Limit.** Three rounds by default. After the third round, stop. Show the operator
the open findings. The operator decides.

**After a revision.** The reviewer checks the earlier findings: fixed, or still
there. It also checks whether the fix broke something near it. A new P0 or P1
remark goes to the operator before anything else. It starts a round only when
the operator says so. A new P2 remark joins the next round.

**Failed review.** A review that is unreadable, cut off, or has no final JSON
block has failed. A failed review is never a clean review. Run it again, or report
that it failed.

**Documents.** The writer revises the file. The agent shows the operator the
result and the open findings. The operator approves the document.

**Candidates.** A round on a worker's candidate goes like this:

1. The reviewer reads the candidate, the brief, the context and the checks. The
   worker's own check results are feedback, not proof. Review the whole lineage:
   every path in `changedPaths` of this run and in `baseRun.paths`, including the
   runs in `baseRun.chain`. Extra files are applied too. A candidate that touches
   `docs/reviews/` or `.tinysdd/` is a P0.
2. Agent: write the report to `docs/reviews/TASK/round-N.md`. Name each path in
   `fileScope.extraPaths` in the report.
3. If the verdict is a revision, the operator decides. Agent: `tinysdd task review
   --id TASK --verdict revision --evidence docs/reviews/TASK/round-N.md --by LABEL`.
   The report becomes the evidence that the next worker run gets.
4. Agent: `tinysdd worker start --task TASK --worker NAME --base-run RUN_ID`.
   NAME, the profile and the limits must be those of the run being revised.
   Anything else is a new operator decision. The base run must be `completed`,
   `timeout` or `tool_limit`, and it must have no scope violation.
5. Repeat from step 1 on the new run. Stop at the round limit.

**Delegation for candidate revisions.** Steps 3 and 4 change the task's state. So
they need the operator's delegation. Ask once per feature. State the scope (the
feature and its tasks) and the maximum number of rounds. Write the delegation to
`docs/reviews/FEATURE/delegation.md` with the date and the operator's name. Use the
`--by` label `AGENT, delegated by OPERATOR`.

The delegation covers only `task review --verdict revision` and `worker start
--base-run` on the listed tasks. It covers up to the stated number of rounds, with
the same worker, profile and limits. It does not cover:

- `--escalated-from`, `worker set`, `profiles new` and `profiles import`.
- `change approve`, `change skip`, `task approve` and `task update`.
- `task apply`, an `accepted` or `blocked` verdict, and `feature accept`.
- The first start of a task. The operator says go for that.

## Adapting to the worker

There is no fixed size limit for a slice. What is too large depends on the
worker. Compare a slice with earlier runs of the same worker in this project,
not with a number.

**Before a start.** Look at the earlier runs of the chosen worker in
`.tinysdd/runs/worker-*/result.json`. Read the `outcome`, the `model`, the
`workerSelection.workerName`, the `taskShape` (the slice size) and the
`limitDetails`. Note how the runs of the same worker and slice size ended.

**After a run that did not complete.** Find the cause before you start again.
Read `tinysdd --json worker events --run RUN_ID`, the run folder's `result.json`
and `stderr.txt`, and `candidateState`, which shows which allowed paths changed.

**Never repeat the same start unchanged.** A start with the same worker, the same
limits and the same slice, after a failure, is not a next step.

| Outcome | Cause in the evidence | Next step to propose |
| --- | --- | --- |
| `timeout` | The run used its time limit (`limitDetails.timeoutMs`). | Split the slice. Or continue from a clean candidate with `--base-run`. Or the operator raises the time limit with `worker set --timeout-ms`. |
| `tool_limit` | The run used its tool calls (`limitDetails.maxToolCalls`). | Split the slice. Or narrow the context. Or the operator raises the limit with `worker set --max-tool-calls`. |
| `response_token_limit` | One model response hit its output cap (`limitDetails`). | Split the slice, so each response is shorter. Or the operator picks a profile with a larger output cap (`profiles new --max-tokens`, then `worker set --profile`). |
| `raw_output_limit` | The captured output reached TinySDD's cap. | Split the slice or narrow the context. No setting raises this cap. |
| `no_progress` | No write call came before the first-write limit. | Make the brief say exactly what to edit first. Or narrow the context. |
| `failed` | The model run or its process failed. | Read `stderr.txt` and the events first. If the worker is the cause, propose a stronger worker. If the environment is the cause, fix it, then start again. |
| `stopped` | The operator stopped the run. | Ask the operator whether to start again. |

Also check `scopeViolations` and `candidateState`. A change outside the allowed
files is a reason to make the brief name the files, or to split the slice.

A failed run can show a suggested worker in its message. That is a suggestion
only. Use it with `worker start --escalated-from RUN_ID` after the operator picks
the worker.

**What you say to the operator.** Give the evidence in two or three lines: the
worker, the slice size, the outcome and what the evidence shows. Then give one
recommended step from the table, and say why it fits the cause.

**What stays the operator's.** Choosing the worker, the limits, the profile and
the slice shape. Changing one of them is the operator's decision. Do not change
the worker or a limit on your own. Do not fall back to another model without a
decision from the operator. Report every change that you make.
