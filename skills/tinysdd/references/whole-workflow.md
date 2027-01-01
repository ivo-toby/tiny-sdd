# Whole workflow: from idea to accepted feature

This is the normal route for a feature: a change with a brief, a design and
slices, built one slice at a time and accepted as a whole. For one small change
(one brief, one task), use the small-change path in [SKILL.md](../SKILL.md).

Command flags are in [cli-workflow.md](cli-workflow.md). Run `tinysdd help
<command> <sub>` for one command's flags.

## Who does what

- **Operator**: answers the interview, approves each document, approves each
  task, starts or allows each step that changes state, applies and accepts.
- **Agent**: interviews, writes documents, runs the reviews, runs the CLI steps
  the operator allowed, and reports.
- **Reviewer**: a different model, or a fresh subagent that did not write the
  work. It only reads. See [Review rounds](#review-rounds).
- **Worker**: the small model that implements one slice in a disposable copy.
  Its output is never acceptance evidence.

The CLI records decisions. It does not judge quality. An agent never approves,
applies or accepts on its own, and a review never counts as an approval.

## Steps

### a. Interview

Agent: ask the operator about the feature, one question per turn.

- Skip the interview if the operator already has a brief. Use that brief as
  `proposal.md`, then go to step b.
- Search the repository before you ask. Do not ask what the code can answer.
- Give two to four real alternatives, each a full answer. Add "You decide and
  write it down" as an option.
- Stop once you know enough for a brief. Ask at most 8 questions by default.
  The operator can stop at any time. Say "enough, write the brief" for that.
- Write the points that are still open under "Open questions" in the brief.
  Write the operator's "you decide" answers as decisions, not as open questions.

### b. Brief

1. Agent: `tinysdd change new --id ID --title "TITLE"`. The ID is lowercase
   letters, digits, `-` and `_`.
2. Agent: write `changes/ID/proposal.md` from the template in
   [task-brief.md](../assets/task-brief.md). Include the "For the operator"
   section and the open questions.
3. Agent: run review rounds on the brief (see [Review rounds](#review-rounds)).
4. Agent: show the operator the document, the open findings and the digest from
   `tinysdd --json change status --id ID` (`documents.brief.digest`).
5. Operator says yes. Then: `tinysdd change approve --id ID --doc brief --by
   OPERATOR --digest DIGEST`. Never approve before that answer.

A later edit to the brief makes its approval `stale`. The stage goes back to the
brief. Approve the brief again. Task approvals that bound the old bytes then show
`stale_approval` in `tinysdd status --feature ID`. Each one needs `tinysdd task
approve` again. If the edit is reverted to the exact approved bytes, the approvals
are fresh again, and nothing needs approving.

### c. Design

1. Agent: write `changes/ID/design.md` and `changes/ID/feature-checks.json`.
   `feature-checks.json` names the whole-feature checks. Each `argv` is an array,
   not a shell string, and names the real test files. Use the
   [artifact format](../../../docs/artifact-format.md) for the fields.
2. Agent: run review rounds on the design.
3. Agent: show the operator the document, the open findings and the digest.
4. Operator says yes: `tinysdd change approve --id ID --doc design --by
   OPERATOR --digest DIGEST`.

Or, on the operator's decision, skip the design for a small change:
`tinysdd change skip --id ID --doc design --by OPERATOR --reason "TEXT"`.
A skip needs the brief to be approved.

A skip does not remove the design files. After a skip, `design.md` and
`feature-checks.json` must still exist and parse, because `change.json` names
them and the validator reads them. The smallest version that passes:

```text
changes/ID/design.md              # one paragraph: no design beyond the brief
changes/ID/feature-checks.json    # the feature check, with argv as an array
```

The `design.md` text must not be empty. `feature-checks.json` must be valid JSON
and name the feature test file in `argv`. This pair passed `change validate
--ready` in a temporary project with one slice. Then `change approve --doc
slices`, `change register` and `task approve` ran as usual.

Approving the design later replaces the skip. Editing the design after its
approval makes it `stale`. Approve it again with the new digest.

### d. Slices

1. Agent: write `changes/ID/change.json`, `changes/ID/deltas/*.json` and one
   folder per slice under `changes/ID/slices/`. Each slice folder holds
   `slice.json`, `brief.md`, `context.json` and `checks.json`. The format is in
   [artifact-format.md](../../../docs/artifact-format.md). The slice brief must
   contain the "Slice test review contract" and "Approved slice requirements"
   sections, copied from `slice.json` and the delta.
2. Agent: run review rounds on the slices. The reviewer checks that each slice is
   small enough for the worker, that each check passes with only that slice, and
   that the dependencies are right.
3. Agent: `tinysdd change validate --change changes/ID/change.json --ready`. Fix
   until it prints `ready`.
4. Agent: show the operator the documents, the open findings and the digest.
5. Operator says yes: `tinysdd change approve --id ID --doc slices --by
   OPERATOR --digest DIGEST`.
6. Agent: `tinysdd change register --id ID`. This creates one task per slice,
   dependencies first. A task is not approved yet.

If a later step finds a problem in the slices, fix the files and repeat from
step 3. Editing approved slices makes the slices approval `stale`.

### e. Each slice

Run the slices in dependency order. `tinysdd next` and `tinysdd status --feature
ID` show the next one.

1. Operator: `tinysdd task approve --id SLICE --by OPERATOR --reason "TEXT"`.
   The agent does not approve a task. An edit to a brief, context or checks file
   after approval makes the task `stale_approval`. Approve the task again.
2. Operator decides which worker runs it, and says go. Check the worker with
   `tinysdd config show --worker NAME`. Then the agent runs `tinysdd worker start
   --task SLICE [--worker NAME]`. It prints a launch id. Without the go-ahead,
   do not start.
3. Agent: poll `tinysdd worker status --id LAUNCH_ID` until `data.status` is
   `finished`. Read the result under `data.result`. Read the run's events with
   `tinysdd --json worker events --run RUN_ID`. The run id is
   `data.result.data.runId`.
4. If the outcome is not `completed`, go to [Adapting to the
   worker](#adapting-to-the-worker) before you start again.
5. If the outcome is `completed`, run review rounds on the unapplied candidate.
   The candidate is `.tinysdd/runs/RUN_ID/workspace-after/`.
6. When the review is clean, agent: `tinysdd task verify --id SLICE --run RUN_ID`.
   The CLI runs the approved checks on the candidate in the host check runner
   and records the result. A failed check exits 1 with `VERIFY_CHECKS_FAILED`.
   It never applies or accepts.
7. Operator decides. Apply first, then accept:
   `tinysdd task apply --id SLICE --run RUN_ID --by OPERATOR`, then `tinysdd task
   review --id SLICE --verdict accepted --evidence PATH --by OPERATOR`. The
   evidence is a file in the project, for example the last review report. A
   `blocked` or `revision` verdict is also recorded with `task review`.
8. Go to the next slice.

Revision after a review round is in [Review rounds](#review-rounds).

### f. Feature acceptance

When every slice of the feature is accepted, the operator decides:

`tinysdd feature accept --feature ID --by OPERATOR --reason "TEXT"`

The CLI refuses with `FEATURE_NOT_ACCEPTED` while a task of the feature is not
accepted. It refuses with `FEATURE_INTEGRATION_CONFIG` if
`.tinysdd/config.json` has no `featureIntegration` command for the feature. Add
one first, on the operator's decision. Then `feature accept` runs that command
through the host check runner before it records the event.

## Review rounds

Use these rounds for a document (brief, design, slices) and for a worker's
candidate.

**Who reviews.** Use a different model for the review. If this session cannot
run one, use a fresh subagent that did not write the work. Give the reviewer
only its prompt and the files. The reviewer is read-only: it does not edit,
approve, apply or accept. If neither is available, say so and label the review
**self-review** in the evidence and in the report to the operator.

**Prompts.** For a document, use
[document-review.md](../assets/review/document-review.md). For a candidate, use
[candidate-review.md](../assets/review/candidate-review.md). The reviewer must
end with the JSON block those prompts describe.

**Classes.** P0 wrong or unsafe. P1 serious defect. P2 a real problem to fix
before acceptance. P3 minor. P4 nit.

- P0 to P2 go back to the writer or the worker, one finding at a time.
- P3 and P4 are listed in the report. They do not start a round.

**Limit.** Three rounds by default. After the third round, stop. Show the
operator the open findings and let the operator decide.

**After a revision.** The reviewer checks the earlier findings: fixed, or still
there. It also checks whether the fix broke something near it.

- A new remark elsewhere is listed. It does not start another round by itself.
- A new P0 or P1 remark goes to the operator before anything else happens. It
  starts a round only when the operator says so.

**Failed review.** A review that is unreadable, cut off, or has no final JSON
block is a failed review. It is never a clean review. Run it again, or report
that it failed.

**Documents.** The writer revises the file. The agent shows the operator the
result and the open findings, and the operator approves the document.

**Candidates.** A round on a worker's candidate goes like this:

1. The reviewer reads the candidate, the brief, the context and the checks. The
   worker's own check results are feedback, not proof.
2. Agent: write the report to `docs/reviews/TASK/round-N.md`.
3. If the verdict is a revision, agent: `tinysdd task review --id TASK --verdict
   revision --evidence docs/reviews/TASK/round-N.md --by LABEL`. The report
   becomes the evidence the next worker run gets.
4. Agent: `tinysdd worker start --task TASK --base-run RUN_ID` starts the next
   round. The base run must be `completed`, `timeout` or `tool_limit`, and its
   candidate must be clean, so no file outside the allowed paths changed.
5. Repeat from step 1 on the new run. Stop at the round limit.

**Delegation for candidate revisions.** Steps 3 and 4 change the task's state,
so they need the operator's delegation. Ask once per feature. State the scope
(the feature and its tasks) and the maximum number of rounds. Write the
delegation to `docs/reviews/FEATURE/delegation.md` with the date and the
operator's name. Use a `--by` label of the form `AGENT, delegated by OPERATOR`.

The delegation covers steps 3 and 4 only. Never record `accepted`, `task apply`
or an approval under it. Those stay the operator's decisions.

## Adapting to the worker

There is no fixed size limit for a slice. What is too large depends on the
worker. Compare a slice with earlier runs of the same worker in this project,
not with a number.

**Before a start.** Look at the earlier runs of the chosen worker. Each run is a
folder `.tinysdd/runs/worker-*/`. Its `result.json` gives:

- `outcome`: the result. See the table below.
- `model.provider` and `model.id`: the model that ran.
- `workerSelection.workerName`: the worker name, when present.
- `taskShape.allowedFiles` and `taskShape.compiledContextBytes`: the size of
  the slice.
- `limitDetails`: the limit that was hit, with its value.

Note the runs of the same worker with the same slice size. Note how they ended.

**After a run that did not complete.** Find the cause before you start again:

1. `tinysdd worker status --id LAUNCH_ID` for the result.
2. `tinysdd --json worker events --run RUN_ID` for what the worker did.
3. The run folder: `result.json`, `stderr.txt`, and `candidateState` (which
   allowed paths changed and which did not).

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
worker, the slice size, the outcome, and what the evidence shows. Then give one
recommended step from the table. Say why it fits the cause.

**What stays the operator's.** Choosing the worker, the limits, the profile and
the slice shape. Changing one of them is the operator's decision. Do not change
the worker or a limit on your own, and do not fall back to another model without
a decision from the operator. Report every change you make.
