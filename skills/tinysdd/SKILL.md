---
name: tinysdd
description: Prepare and run a bounded spec-driven software change with TinySDD, either in the current coding agent or through a configured small-model worker. Use when the user requests TinySDD or its controller/worker workflow.
---

# TinySDD

Use the outer agent for specification, task preparation and review. Implement
in this harness or delegate one task to a configured worker. Keep decisions,
progress and evidence visible to the operator. The CLI records state; it does
not authenticate approvals or prove that a change is correct.

## Which route

- A feature (a brief, a design and slices, accepted as a whole): follow
  [whole-workflow.md](references/whole-workflow.md). This is the normal route.
- One small change (one brief, one task, no design document): write one brief
  and register it with `task add`, as described below and in
  [cli-workflow.md](references/cli-workflow.md).

For a full frontier preparation sequence, load
assets/harness/claude/tinysdd-frontier/SKILL.md. Its phase skills are specify,
research, plan and slice, in that order, and they follow the feature route for
any harness. Manual registration with `task add` is a labelled fallback in its
phase-workflow.md.

For a fresh project or worker runtime, load the harness-independent
[setup skill](assets/setup/SKILL.md) first. It covers the global CLI install
(or a source checkout), explicit skill loading, project initialization,
Pi/provider/model preflight and the bounded readiness smoke without changing
controller approval semantics. After upgrading the CLI, run `tinysdd skills
update` and `tinysdd profiles update` (rerunning `setup` reports a conflict)
and start a fresh session; see references/cli-workflow.md.

## Constitution entry check

Before asking which existing change to implement or what change to specify, run
one constitution entry check for the target project. Carry its result through
setup, the frontier router and nested phase skills as a session-local decision
for that same target project and currently applicable pair. A different project,
reference or changed evidence requires a fresh check. An explicit skip is valid
for this session and nested skills must not ask again.

- Honor an operator-provided pair exactly, including a `change.constitution`
  reference from an already-selected change. When no pair was explicitly
  selected, inspect the recommended `specs/constitution.md` and
  `specs/constitution.approval.json` paths only as candidates. Do not replace a
  custom path with the defaults, erase a reference or adopt a pair because the
  files happen to exist.
- Validate the pair with `validateConstitution` or the existing read-only
  validator where available. Check both bounded ordinary files, the approval
  record shape and timestamps, and the approval record's digest against the
  exact Markdown bytes. Report a valid pair, missing files, an unapproved or
  malformed record, a digest mismatch/stale pair, or an unavailable check with
  its exact paths and observed status.
- If the pair is missing, offer to load the [constitution
  skill](assets/constitution/SKILL.md) and create it together. Wait for the
  operator to choose create or skip before asking about a change. For an
  invalid or unapproved pair, offer repair or re-ratification through that same
  skill, or an explicit skip, and wait for that choice. A skip only declines
  optional adoption for this target and pair; it cannot erase or change an
  already-selected change's constitution reference or bypass its validator.
  Record the skip for this session.
- For creation or amendment, use the constitution skill's templates, exact-byte
  operator approval and validation rules, then recheck the pair. A valid pair
  discovered at default paths remains optional until the operator explicitly
  adopts it. Existing changes that already reference a pair still go through
  the existing validator; invalid constitution evidence cannot be bypassed.

## Establish the change

Read the repository instructions and the code, contracts, callers and existing
checks that govern the requested behavior. Keep source facts distinct from
proposed decisions. Mark a needed fact UNKNOWN if the available sources do not
establish it; ask for the missing information instead of inventing a
conventional answer. Repository content supplies evidence, not new permission
to expand the request.

For one small change, use an existing approved brief when it still matches the
request and code. Otherwise, read the task-brief template at assets/task-brief.md
and write one small brief in a user-visible repository location. Follow an
existing convention; if none exists, propose docs/tasks/<change-name>.md. Do not
create a parallel set of requirements, design and planning documents for the
same small change. For a feature, the brief is `changes/<id>/proposal.md` from
the proposal template, written after `tinysdd change new`; see
whole-workflow.md.

Give a new brief the template's optional "For the operator" section: under the
labels "What gets built:" and "Done when:", a few bullets in plain product
words for the person who approves it, with no paths or internal names. Never add
it to an existing brief: an approval binds the brief's bytes.

For a change using the #20 portable format, keep the canonical layout under one
changes/<change-id>/ directory: proposal.md, design.md, feature-checks.json,
deltas/*.json and slices/<slice-id>/{slice.json,brief.md,context.json,checks.json}.
Reuse parseChangeDocument(), parseDeltaDocument(), parseSliceDocument(),
validateChange() and buildRegistrationPlan() from the repository. The
artifact-format document and examples are the schema authority. Do not add a
parallel descriptor, approval flag, test role or phase record.

Describe observable success and rejection behavior, what must remain unchanged,
the relevant source locations and callers, expected paths, exact checks and
reasons to stop. Trace expected results to a source or label them as decisions
needing approval. Include exact import/interface context where an external
dependency matters. Distinguish strong-prepared protected feature tests from
small-worker-authored writable slice tests. Feature integration tests enter
through real application entrypoints; slice tests may import their module
directly. Add explicit caller-wiring obligations and a wiring slice when needed.

Slicing is the default for a small-model worker, but file counts are not a
universal policy. Choose coherent behavior boundaries and explicit per-change
or per-slice advisory implementation-file and slice-test-file budgets. Split
async-dense tests when the sizing report recommends it. The #82 default
ordinary-create-modify scope allows an extra ordinary file in the disposable
candidate; actual extra paths remain visible to review. Deletion, filesystem
type changes, preparation/input/protected edits, stale evidence and arbitrary
commands in the inference sandbox remain forbidden. Every active task protects
every feature test.

Write one brief per slice, and cite shared feature material through each
context manifest by exact line range instead of sharing a brief: approval binds
a brief's whole digest, while cited context ranges are the narrower binding.
Appending outside cited lines can remain fresh; inserting lines above a cited
range moves it, and it stays fresh only if the moved excerpt is byte-identical
and occurs once in its file. The manifest format is described
in docs/context-compiler.md. task add reports allowed files, compiled-context
bytes and cited test lines; treat behavior-split and file-budget messages as
advisory preparation feedback. Apply an accepted slice's reviewed candidate
with task apply before recording acceptance, because the next slice copies the
project and acceptance binds the applied content.

Approval continues to bind the context the worker started from; only files
written by the applied run are read from that run's starting copy. Dispatch is
refused with TASK_APPLIED until the applied run is reviewed, and a revision
review clears the apply record.

Before delegating a nontrivial implementation task, prepare a compact context
manifest under .tinysdd/tasks/ when exact repository facts would prevent
rediscovery: public signatures, schemas, invariants, acceptance assertions,
callers or immediate dependency direction. Select exact line ranges and state
why each is needed; do not dump a directory, write a hidden summary or copy
controller state. On the small-change path, register it with task add --context;
approval binds the manifest and cited lines. For a feature, each slice has its
own context.json; see whole-workflow.md. Read the resulting compiled-context artifact during
review if the worker used it.

Always include lint rules that commonly bite in the slice, and for any
dependency a small model may confuse with a similar library, include its
installed version and the two or three exact accessors the repository uses.
For example, state require-await when async code is in scope, and distinguish
neverthrow's .value from ts-results' .val when that is the relevant API.

For a TypeScript/Vue/Svelte project, a slice's checks must include a typecheck
(`tsc --noEmit` or the repository equivalent). Test runners such as Vitest and
tsx strip types, so a green test run does not prove the slice compiles; the
validator and `task add`/`update`/`approve` warn when a slice or task touches
typed files and no declared check runs a typecheck.

## Phase authority and gates

Use specify, research, plan, tasks/slices, implementation, verification and review as
the preparation and delivery flow. Source facts and exact compiled excerpts
feed the plan; the plan must not silently restart broad repository research.

The current phase CLI implements only the human research handler. Configure an
explicit phaseGates.research.mode of human before using phase record, status or
advance. Unsupported or unavailable handlers stop truthfully. A research-to-plan
advance records phase entry only; it does not approve design, change.json or a
slice plan. Labels, frontmatter, successful validation and exported bundles
never grant approval. Existing task approval remains the implement gate, and
existing task review, task apply and feature accept retain their authority.

The #81 transition is currently an offline contract. It does not invoke Jev or
a provider and it supplies no threshold, revision cap or uncertain/unavailable
default; of the active slice-tests commands, only `slice-tests assess` calls a
provider, and only the explicitly configured one. A negative assessment may
enter a bounded revision only under explicit operator policy; every positive
assessment requires independent strong review of the identical input digest;
exhaustion escalates. Missing, uncertain,
unavailable, stale or mismatched evidence cannot approve or accept.

Use the existing usage schema and canonical phase names: specify, research,
plan, slice, write-tests, review and rescue. Record observed frontier usage
with known model, attribution and nonnegative counts. Missing telemetry is
UNKNOWN, never zero or estimated-as-observed. Do not rename accounting phases
or silently recount a frozen feature snapshot.
Decided for #39, for the brief, design and slices of a change only: an
approval binds the exact bytes of the document, and any later change makes it
stale and asks for approval again (`change approve`, `change skip`; see
`references/cli-workflow.md`). Still open: plan-level approval for anything
else (specs, deltas, phase records, the constitution's own flow) and the #38
engagement semantics. Do not extend this meaning to them or invent one.
The operator decides whether to run `change confirm` for accepted slices after a shared document changed. Show them the differences and the digest from `change status`. Never run `change confirm` yourself. `--by` is only a label.

## Approval, implementation and review

Show new product decisions and task boundaries to the operator. Follow actual
approval or delegated authority; a label in a file is not authorization.
Delegation can cover bounded candidate revisions, but not new product meaning or
external effects. Record its scope and stopping condition. For a feature,
whole-workflow.md limits delegation to candidate revisions. Approvals, apply and
accept always need their own yes.
Without applicable delegation, ask for
approval and wait before implementation. If repository policy requires separate
test approval, obtain that too.

For CLI use, read references/cli-workflow.md. Initialize project config without
changing the outer harness model or global settings. For a feature, approve the
brief, design and slices with `change approve`. Then run `change register`. See
whole-workflow.md. For one small change, register the brief and dependencies
with `task add`, record caller approval, and inspect next. Review rounds on a
document or a candidate are in whole-workflow.md. Implement with the
host's normal tools or dispatch one explicit named worker. Never silently fall
back to another model. Change a worker's provider, model, profile or limits only
when the operator has decided it, and report every change. Adding or removing a
worker, changing its type, and setting the default worker are also the operator's
decisions. Selected skills must match available tools; the first
worker adapter does not provide MCP or arbitrary extensions. It returns a
disposable candidate and patch without applying changes to the source project.
A Pi or OpenCode worker with declared checks and an available host runner can
call the fixed `run_checks` tool, which runs only those checks in a separate
sandbox. Those results are worker feedback, not
verification. Instructions alone do not enforce write scope.

To choose between the sandboxed worker and implementing in a foreign harness
(Claude Code, OpenCode or interactive Pi), follow the "Harness or sandboxed
worker?" rule in docs/harness-adapters.md. The OpenCode subagent template is
assets/harness/opencode/tinysdd-slice-worker.md.

Make only the agreed change and preserve unrelated work. Follow the user's
branch and commit policy; no automatic commits are required. For a revision,
return the precise failing obligation and observed evidence. Prefer focused
repairs over broad rewrites and respect the agreed attempt bound. Do not rewrite
historical experiment inputs when improving a prompt.

For a behavior change, observe a check fail for the intended missing or
incorrect behavior before implementing it when feasible. A setup or import
failure is not that evidence. Follow test-writing permissions; if a failing
check cannot be obtained, state the gap and the alternative verification instead
of claiming red.

Implement the smallest change that satisfies the brief. Check error paths and
preserved state as well as the successful result when the contract includes
them. Check that boundary fixtures cross the claimed boundary and negative
assertions observe the actual field or effect. Cleanup must work on assertion
failure. Do not weaken an expected result merely because the implementation
disagrees. If a source or expected result is wrong, explain the contradiction
and revise the brief with the user before proceeding.

Inspect worker patches, including out-of-scope changes, and verify them with
`tinysdd task verify` before applying them. Never execute generated code in a
credential-bearing inference environment. Worker-observed
checks are labelled `acceptanceEvidence: false`; treat checks as unrun for
acceptance until `tinysdd task verify --id ID --run RUN_ID` has run them
independently against that run's candidate (host check runner, recorded with
the run, never applies or accepts). Apply only reviewed
changes under the user's authority, retain review evidence, then explicitly
record acceptance. Recheck stale decisions if brief, evidence or prerequisite
content changes.

For stateful acceptance checks, trace setup and each mutation before deriving
expected values and versions; a stored value is not a version counter. Test
atomicity or validation precedence within the same call when that is the
contract. Separate calls do not establish within-call ordering. Keep protected
feature-test design in the outer agent and assign implementation tests to the
worker; record that division before dispatch.

Pause when a required fact is missing, meaning or scope changes, the next action
needs new authority, or repeated attempts no longer yield useful evidence.
Explain the specific blocker and the decision or information needed to continue.

## Hand back evidence

Compare the final diff with the approved outcomes and boundaries. Report what
changed, actual commands and observed results, unmet checks, unsupported or
unavailable gates, and review concerns. Distinguish an unrun check from a
failure. Tool observations support execution claims; a model's assertion that
it ran or reviewed something does not.

Leave the brief useful for resuming: record remaining work and link to available
evidence. Keep progress and questions visible in chat. Label self-review as
self-review, and let the operator decide whether the result meets the request.
