# CLI workflow

For the route from idea to accepted feature, read
[whole-workflow.md](whole-workflow.md) first. This file gives the command detail.

Run `tinysdd --help` for the installed interface: it lists the commands grouped
by phase with one-line descriptions and the normal flow. Each command also has
its own help with usage, flag meanings, defaults and an example, via
`tinysdd <command> [<sub>] --help` or `tinysdd help <command> [<sub>]`. In a
source checkout use
`node /absolute/path/to/tiny-sdd/bin/tinysdd.mjs`; run it from the target project
or select `--project /path/to/project`. Add `--json` for machine-readable output.
Commands written as `node scripts/<name>.mjs` below are repository scripts: they
are not part of the installed CLI, the npm package or the global skills bundle,
so run them from a TinySDD source checkout.

For global onboarding from a reviewed release, install the CLI with
`npm install --global tinysdd` and run `tinysdd setup` without `--project`
(`setup`, `skills update` and `profiles update` are global and refuse
`--project` with `SETUP_PROJECT_UNSUPPORTED`). It checks Node/Pi/sandbox/model
metadata, downloads the matching versioned archive, and installs the complete
global resource tree (`skills/` and `docs/` under `~/.agents/tinysdd`, linked
as `tinysdd` and `tinysdd-setup` from `~/.agents/skills` and `~/.claude/skills`)
plus the profile registry (`~/.config/tiny-sdd/registry/`). It
does not install prerequisites, inspect credentials, start services or run
inference; use `init` separately for project configuration. A symlinked
`~/.claude/skills`, `~/.agents/skills` or `~/.agents/tinysdd` (dotfiles setups)
is resolved to its real path before the conflict checks run. To upgrade:

```sh
npm install --global tinysdd@latest
tinysdd --version
tinysdd skills update
tinysdd profiles update
```

`skills update` and `profiles update` replace the installed skills bundle and
registry with the new version's archive; local profiles in
`~/.config/tiny-sdd/profiles/` and project configuration are left alone.
Rerunning `setup` after an upgrade fails with `SETUP_CONFLICT` instead, because
the installed files differ from the new release. `tinysdd models` warns when
the installed registry is from another version. Start a fresh agent session
afterwards so it loads the updated skills. The
initial version/tag bootstrap and the automatic OIDC-backed release workflow
are described in [the release guide](../../../docs/releases.md).

On Linux, setup runs a bounded direct bubblewrap startup probe with the worker's
user/PID/network namespace and core mount shape and the trusted no-op `/usr/bin/true`.
This establishes only sandbox startup. A present-but-blocked probe makes worker
readiness false while skills installation continues; human and `--json` output
include the status and a reproduction command. Run it from the same host or
container, inspect `/proc/self/uid_map` and the optional AppArmor restriction
flag, and have the administrator responsible for that boundary review the
policy. Do not bypass the sandbox or disable global restrictions; see the
[Linux setup guidance](../../../docs/setup.md#linux-bubblewrap-startup-failures)
for conditional Ubuntu/AppArmor and container/Incus advice.

After `setup`, start a fresh Claude or Codex session in the intended project.
Invoke `/tinysdd-setup` in Claude or `$tinysdd-setup` in Codex; the installed
setup skill guides project/model setup and your first worker trial. Then load
`/tinysdd` or `$tinysdd` for this workflow. If discovery is unavailable, start
a new session or restart the harness.

For a source checkout instead of the global installation, start Claude or Codex
from this checkout and use the native repository registration for the
harness-independent setup skill. These registrations are scoped to this
checkout and do not install skills into the target project. The setup skill
explains the published or source-checkout route, explicit loading of the
product/router/phase skills, supported Node/Pi layouts, provider/model and
credential boundaries, reusable `init`/`config validate`/preflight, and the
bounded synthetic readiness smoke.

For the separate, offline decision-model evaluation foundation, see
[docs/decision-evaluation.md](../../../docs/decision-evaluation.md). It consumes
explicit dataset, saved-prediction, and optional metrics files; it does not call
a provider or alter controller state:

```sh
node scripts/evaluate-decisions.mjs \
  --dataset data/decision-dataset.json \
  --predictions data/predictions.json \
  --metrics data/metrics.json \
  --output data/evaluation-report.json \
  --json
```

The report output path must be new and must not overwrite the dataset,
predictions, metrics, or validated evidence files.

The dataset keeps worker observations separate from human-reviewed labels,
verifies source-file digests, rejects split-group leakage, and counts synthetic
fixtures separately from the 50 real failure-triage labels still required by
issue #32. Missing measurements remain `UNKNOWN`.

For the separate offline Laya experiment, see
[docs/laya-training.md](../../../docs/laya-training.md). Its exporter accepts
an explicit four-label choice question, retains only real reviewed failure
triage cases with nonempty check logs, preserves the #32 partitions and groups,
and writes a new digest-bound training bundle. The recipe remains unexecuted:
it does not install Python, download a checkpoint, call a provider, or claim a
trained-model result.

Issue #40 adds an offline provider observation replay. It requires two or more
saved provider identities, validates all dataset evidence and #32 bindings
before any write, and defaults to shadow mode without invoking a model:

```sh
node scripts/observe-decisions.mjs \
  --project /path/to/project \
  --dataset data/decision-dataset.json \
  --predictions data/provider-predictions.json \
  --providers data/provider-metadata.json \
  --output data/provider-observations.json \
  --log-task failure-triage \
  --json
```

Replay records retain case IDs and decision points. Because #32 predictions do
not bind their original typed question, `questionSha256` stays `UNKNOWN`; an
optional `--questions` file is validated and recorded only as
`replayQuestionSha256` mapping metadata.

`--providers` supplies model identity and explicit availability; omitted model,
calibration and threshold metadata remains `UNKNOWN`. `--output` refuses an
existing or input/evidence path. `--log-task` is the only way to append the
validated, digest-only observations to `.tinysdd/runs/decisions/`; omitting it
leaves the existing ledger and controller state unchanged. `enforce` is
unsupported until real reviewed comparisons and operator-approved thresholds
exist.

Controller-only setup needs no model:

```sh
tinysdd init
tinysdd task add --id validation --brief docs/tasks/validation.md --allow src/validation.ts,tests/validation.test.ts
tinysdd task approve --id validation --by operator --reason 'User approved the brief in this conversation'
tinysdd next
tinysdd task packet --id validation --json
```

Attribution and reason must reflect actual authority, not the example text.
For dependent tasks use `--depends-on validation`. State and review artifacts
live under `.tinysdd/runs/`; briefs remain user-visible project documents.

## Frontier preparation phases

For a full feature, load the [project-local frontier router](../assets/harness/claude/tinysdd-frontier/SKILL.md). It links
separate specify, research, plan and slice skills and their #20 templates.
Before asking which change to implement or specify, run the constitution entry
check for the target project. Honor an explicitly selected Markdown/approval
pair, including custom paths; otherwise inspect the recommended pair only as
candidates. Use `validateConstitution` or the existing read-only validator
where available and report valid, missing, unapproved, malformed,
mismatched/stale or unavailable state honestly. If missing, offer to load the
[constitution skill](../assets/constitution/SKILL.md) and create it together,
then wait for create or skip. If invalid, offer repair or re-ratification or
skip and wait. Carry an explicit skip through nested skills without repeating
the offer for the same target project and pair. A different project, reference
or changed evidence requires a fresh check. A skip declines optional adoption
only; it cannot erase an existing change reference or bypass its validator. A
valid pair found at the defaults remains optional until the operator adopts it.
Keep `change.constitution` optional: a project file's presence alone does not
adopt it into a change, and existing references remain subject to validator
rejection when their evidence is invalid. After the entry check, load the
constitution skill when the operator chooses creation, repair, re-ratification
or amendment, or adopts an existing valid pair, before specify.
Use the phases in that order:

1. Specify requirements, rejection and preservation behavior. Keep proposed
   decisions and UNKNOWN facts visible.
2. Research exact source excerpts, callers, checks, dependency accessors and
   lint facts in the existing context-manifest shape. Research evidence is
   retained cited bytes, never a small-model interpretation.
3. Plan against those excerpts with proposal.md, design.md, deltas and
   change.json. The plan names real entrypoints, wiring slices, protected
   feature tests, writable direct-import slice tests and advisory budgets.
4. Slice the coherent DAG into slice.json, brief.md, context.json and checks.json.
   Validate with the existing read-only script before registration.

The frontier phase files prepare artifacts only. A successful validator,
frontmatter value, or phase label does not approve anything. They do not bundle
the TinySDD CLI, scripts or schemas. Set this root when working from any
directory; `TARGET_PROJECT` owns the descriptor set and controller state, and
the `tinysdd` command comes from the installed CLI:

~~~sh
TARGET_PROJECT=/absolute/path/to/project
~~~

The current phase CLI supports only the human research gate:

~~~sh
tinysdd --project "$TARGET_PROJECT" \
  phase record --phase research --feature reservations \
  --proposal changes/reservations/proposal.md \
  --context changes/reservations/research.context.json \
  --by operator --reason 'Reviewed the cited research inputs'
tinysdd --project "$TARGET_PROJECT" \
  phase status --feature reservations
tinysdd --project "$TARGET_PROJECT" \
  phase advance --from research --to plan --feature reservations \
  --by operator --reason 'Research is current and complete'
~~~

The research-to-plan advance records phase entry; it is not plan artifact
approval. Unsupported or unavailable phase handlers stop truthfully. Existing
task approval remains the implement gate. Each active task protects every
feature test. Use featureIntegration's typed argv, testPaths and entrypoints
with the existing safe host runner for final feature acceptance; direct-import
slice tests cannot substitute for a real-entrypoint integration test. The #82
ordinary-create-modify scope allows ordinary extra files, while file lists and
budgets remain advisory and deletion remains ineligible.

The pure #81 transition helper is offline; of the active `slice-tests`
commands, only `slice-tests assess` invokes a provider, and only the explicitly
configured one.
Negative assessments use only an explicit bounded revision policy; every
positive assessment requires independent strong review of identical bytes;
exhaustion escalates. Thresholds and uncertain/unavailable routes have no
implicit defaults. #39 is decided only for the three change documents (see
"Change stages" below); do not infer plan approval elsewhere or #38 engagement semantics.
Record observed frontier usage only with the existing canonical usage phases;
missing telemetry is UNKNOWN, never zero.

### Change stages: brief, design and slices (#256)

A feature is a `changes/<id>/` directory. Its progress is derived, never stored:
`idea` (the change exists, no `proposal.md`), then the first of `brief`,
`design`, `slices` that is not approved or skipped, then `build` (all slices
registered as tasks) and `accepted` (an existing `feature accept` event covers
the change's tasks). Editing a document after it was approved makes the approval
`stale` and moves the stage back to that document.

| Document | Files (exact bytes) |
| --- | --- |
| `brief` | `changes/<id>/proposal.md` |
| `design` | `changes/<id>/design.md`, `changes/<id>/feature-checks.json` |
| `slices` | `changes/<id>/change.json` and every file under `changes/<id>/slices/` |

Per document the state is `missing`, `draft`, `approved`, `stale` or `skipped`.
Its digest is the SHA-256 of the lines `<project-relative path>\0<file sha256>\n`
in path order, so any edit, new file or removal changes it. `deltas/` is not part
of any digest, and has no approval of its own. `change.json` must name `proposal.md`, `design.md`,
`feature-checks.json` and all slice files inside the change directory; approval
of `slices` is refused otherwise, since an edit elsewhere could not make it stale.

```sh
tinysdd change new --id reservations --title "Table reservations"
tinysdd --json change list
tinysdd --json change status --id reservations
tinysdd change approve --id reservations --doc brief --by operator --digest "$DIGEST"
tinysdd change skip --id reservations --doc design --by operator --reason "small change"
tinysdd change approve --id reservations --doc slices --by operator --digest "$DIGEST"
tinysdd change register --id reservations
tinysdd task approve --id reservations-s1 --by operator --reason "reviewed"
```

- `change new` writes `change.json` (a skeleton with empty lists, so `change
  validate` refuses it until it is filled in) and `title.txt`. No document is
  created. `archive` is not a valid id; `changes/archive/` is skipped by `list`.
- `change list` is cheap (no validation, no context compilation) and never fails
  as a whole because one change is broken: that change appears with
  `"valid": false` and an `error` code and message.
- `change status --json` gives each document's `state`, `digest`, `files`,
  `approval`, `skip` and, for a draft or stale document, `approvable`
  (`{ ok: true }` or the code and message `approve` would refuse with). Pass
  `documents.<doc>.digest` back to `change approve --digest` exactly as shown.
- `change approve` records the approval only if the files still hash to
  `--digest`, the document exists and validates (brief and design: non-empty,
  and `feature-checks.json` parses; slices: `change validate --ready`), and the
  every earlier document (brief, then design) is approved or skipped. Approving what is already approved
  with the same digest changes nothing (`alreadyApproved: true`).
- `change skip` is only for the design and needs the brief approved. A skip
  binds nothing; approving the design later replaces it.
- `change register` registers every slice as a task labelled with the change id,
  dependencies first, copying brief, context and checks to
  `.tinysdd/tasks/<slice>.*` as in the manual steps below. It is refused while
  any document is not approved or skipped (`CHANGE_DOC_NOT_APPROVED`) or is stale
  (`CHANGE_DOC_STALE`), and when a slice id is already a task of another feature
  (`CHANGE_TASK_CONFLICT`, nothing registered). Slices that are already tasks are
  left alone, and a run lists the ones that differ; a rerun after a failure registers the rest. It never approves a
  task: each one still needs `task approve`, and review, apply and `feature
  accept` keep their authority.
- `change register --update --by OPERATOR --reason TEXT --digest DIGEST` renews
  the open tasks whose registered brief, context, checks, allowed paths, protect
  entries, dependsOn or worker differ from the approved slices, or whose preparation
  file list gained or lost a file (changed bytes alone are not a difference; a changed
  check is listed by id with its fields),
  in one action with the new slices. Run it after a run without `--update` has
  listed the differences and their digest; a digest that no longer matches is
  refused and nothing is written. A renewed task loses its approval and keeps its
  old shape in `revisions`; its `applied` record moves into that revision, and
  retained runs stay. Planned slices are checked together first: a cycle, a
  dependency on a closed or unregistered task, a closed task with a planned id
  (`CHANGE_TASK_CLOSED`: it needs a new id) or a running worker launch of a
  renewed task (`WORKER_LAUNCH_RUNNING`) refuses the whole action. An accepted
  task is never renewed; it is listed with `task supersede`. A task whose slice
  names no worker keeps the worker the operator chose. A run that finds no
  difference changes no task. A foreground `worker run` is not seen by the
  launch check: stop it first. `--base-run` accepts a run from before the update
  when its changes pass the task's protect, input and preparation rules; it does
  not compare them with the new allowed paths.
- An accepted slice stays accepted when another slice's files change, but only
  for four files: a sibling's `brief.md`, `slice.json`, `checks.json` or
  `context.json` under `changes/<id>/slices/<dir>/`. Any other file in a sibling's
  folder (a protected contract, a feature test, a nested file) stales it. The own
  folder is the one whose `brief.md` holds the brief bytes the approval bound; when
  more than one bound file holds those bytes, no folder counts as a sibling. The
  slice's own brief, context and checks are its own wherever their files sit, so
  an edit to them stales it, wherever the file sits. The own folder, the
  own brief, context and checks, candidate files, feature tests, protected
  contracts, the constitution and cited excerpts still stale an accepted slice.
  `change validate` refuses a new slice whose brief, context or checks sits in
  another slice's folder or in `deltas/` (`SLICE_INPUT_IN_OTHER_FOLDER`), and a
  new `protect` entry, feature test or constitution inside a change's `slices/`
  or `deltas/` folder (`PROTECTED_PATH_IN_CHANGE_FOLDER`). A slice that is already
  registered keeps such an input or path, with a warning, and an edit to it still
  stales that slice; move it and update an open slice (`task update`, and
  `--protect` for a protect path). Approval
  and everything that uses it (dispatch, apply, `task approve`, review, verify)
  stays as strict as before, so an open slice bound to the edited file still
  needs `task approve`.
- A changed shared document (`change.json`, `proposal.md`, `design.md`,
  `feature-checks.json`, or a direct `deltas/<name>.json`) makes each accepted
  slice it binds `stale` until the operator confirms it. Other files under
  `deltas/` are not shared. A delta has no approval of its own: the confirmation
  is its only check. Approve the new document (a skipped design counts as settled,
  as for `register`, and its changed files are listed like any shared document),
  then read the digest and the list under `confirmation` in `change status --json`,
  and confirm that exact list in one action: `change confirm --id ID --by LABEL
  --digest DIGEST`. A dependent is confirmed with its dependency in the same
  action; a slice that another cause keeps stale, or that depends on one that
  another cause keeps stale, is not confirmed and stays blocked until that cause
  is settled.
  `change confirm` refuses a stale document (`CHANGE_DOC_STALE`), a digest that no
  longer matches (`CHANGE_CONFIRM_DIGEST_MISMATCH`) and an empty list
  (`CHANGE_NOTHING_TO_CONFIRM`). A slice whose candidate files, checks or other
  inputs changed is never confirmed; it is listed under `refused`. Confirming is
  the operator's decision: `--by` only records a label.
- `change status` gives, for each changed document, the project-relative path of
  an older copy kept in a recent run's `workspace-before/` (for a diff), or says
  to use git. `status --json` shows a stale accepted task's changed files as
  `staleAcceptance`, with whether `change confirm` can settle it, its changed
  files and its `reasons`: every reason an acceptance is not current, each with a
  stable code (`approval`, `brief`, `context`, `checks`, `shape`, `dependency`,
  `evidence`, `candidate`, `slice-tests`, `protected`, `other-input`, `shared`) and,
  where the stored data names one, the path, paths or task. A `dependency` reason
  with `settles: true` is settled by the same confirmation. The human `status`
  line names only the causes and one next step; `--json` keeps the full lists.
- Approvals are controller state in `.tinysdd/runs/controller.json` under the
  optional `changeApprovals` key, written only by these commands. No source
  document carries an approval flag.
- A skipped design still needs `design.md` and `feature-checks.json` to exist,
  because `change.json` names them and the validator reads them.
- `accepted` is derived from the latest `feature accept` event whose task list
  still equals the change's tasks; whether that acceptance is still fresh is
  `feature report`'s answer.

### Validating and registering a change by hand (fallback)

Use `change register` for an approved change. It does the copy and `task add`
steps below. Use the manual route only when `change register` cannot run.

For a portable change descriptor, validate the bounded preparation and print a
read-only topological registration plan:

```sh
CHANGE_ROOT_RELATIVE=changes/example
CHANGE_RELATIVE="$CHANGE_ROOT_RELATIVE/change.json"
TASK_ROOT_RELATIVE=.tinysdd/tasks
TASK_ROOT="$TARGET_PROJECT/$TASK_ROOT_RELATIVE"
SLICE_ID=s1
BRIEF_SOURCE_RELATIVE=changes/example/slices/s1/brief.md
CONTEXT_SOURCE_RELATIVE=changes/example/slices/s1/context.json
CHECKS_SOURCE_RELATIVE=changes/example/slices/s1/checks.json

tinysdd --project "$TARGET_PROJECT" change validate \
  --change "$CHANGE_RELATIVE" --json
```

With `--json` the CLI prints the standard `{ ok, data }` envelope, so the plan
is at `.data.registrationPlan` (the old standalone script printed the bare
object; the subcommand wraps it). The validator only prints destination paths in the plan. Read the selected
slice descriptor's actual `brief`, `context` and `checks` paths; a source folder
need not match the slice ID. Copy those exact descriptor inputs to the fixed
target paths before `task add` and approval:

```sh
mkdir -p "$TASK_ROOT"
cp "$TARGET_PROJECT/$BRIEF_SOURCE_RELATIVE" "$TASK_ROOT/$SLICE_ID.md"
cp "$TARGET_PROJECT/$CONTEXT_SOURCE_RELATIVE" "$TASK_ROOT/$SLICE_ID.context.json"
cp "$TARGET_PROJECT/$CHECKS_SOURCE_RELATIVE" "$TASK_ROOT/$SLICE_ID.checks.json"
tinysdd --project "$TARGET_PROJECT" task add --id "$SLICE_ID" --feature example \
  --brief "$TASK_ROOT_RELATIVE/$SLICE_ID.md" --context "$TASK_ROOT_RELATIVE/$SLICE_ID.context.json" \
  --checks "$TASK_ROOT_RELATIVE/$SLICE_ID.checks.json" \
  --preparation specs/example.md \
  --allow src/example.mjs,tests/example.test.mjs --protect tests/contract.test.mjs
```

Repeat in topological order for dependencies. Copying the bytes explicitly keeps
the registered packet inputs identical to the approved descriptor files; carry
every `allow`, `protect`, `preparation` and `dependsOn` value from the plan,
using `--depends-on` for dependencies, and the plan's `worker` and
`workerReason` as `--worker` and `--worker-reason` when the slice names one. An absent preparation entry remains an
absence check and is not added to `--protect` until it exists. The validator does
not create controller files.

The plan reports separate writable slice-test and protected feature-test roles,
advisory file sizing and the current default `runtimeScope` (ordinary
create/modify). To export a freshly
approved slice, use a new directory under an existing canonical parent outside
the source project (an output inside it fails with `BUNDLE_OUTPUT_COLLISION`; a
relative `--out` resolves against the current directory, not `--project`); the
exporter checks packet identity and writes no project files or controller state:

```sh
BUNDLE_OUT="/absolute/canonical/tmp/${SLICE_ID}-bundle"
tinysdd --project "$TARGET_PROJECT" change export \
  --change "$CHANGE_RELATIVE" --slice "$SLICE_ID" \
  --out "$BUNDLE_OUT" --json
```

Use the optional `--feature NAME` label to group slices, then filter the view
with `status --feature NAME`. Human `status` draws open tasks as a dependency
tree; `status --json` includes each task's global topological `order` and sorted
non-retired `dependents`, so filtering does not renumber the graph. Accepted
tasks include their applied worker run, while closed and superseded tasks are
listed after the tree with their successors:

```text
broker-s1  accepted (applied from worker-…)
├─ broker-s2  ready
│  ├─ broker-s4  blocked (requires broker-s2)
│  └─ broker-s5  blocked (requires broker-s2, broker-s3, broker-s4)
└─ broker-s3  pending_approval
```

Record a manually observed usage row with explicit phase, model and feature or
task attribution. Counts are nonnegative safe integers and missing telemetry is
never converted to zero:

```sh
tinysdd usage record --phase review --model frontier/model --input 1200 --output 400 --feature reservations
tinysdd usage report --feature reservations
```

The optional phase ledger provides the first end-to-end gate for research. Set
an explicit policy before recording it:

```json
{
  "schemaVersion": 1,
  "workers": {},
  "phaseGates": { "research": { "mode": "human" } }
}
```

```sh
tinysdd phase record --phase research --feature reservations \
  --proposal docs/research-proposal.md --context docs/research.context.json \
  --by operator --reason 'Reviewed the current research inputs'
tinysdd phase status --feature reservations
tinysdd phase advance --from research --to plan --feature reservations \
  --by operator --reason 'Research is current and complete'
```

Phase status requires an explicit feature; independent features are reported
separately and are never folded into an aggregate approval view.

The research-to-plan transition records phase entry only. It does not approve
a plan artifact or satisfy a later research predecessor requirement.

Research records retain bounded proposal and manifest references plus exact
compiled cited excerpts. The record becomes stale when cited content, inputs,
policy, configured predecessor, or named producer qualification changes.
Only the human handler is implemented; other modes report unavailable and
cannot masquerade as operator approval. Existing task approval remains the
implement-phase gate.

A producer-only research entry is normalized to required qualification; a
named producer paired with `qualification.required: false` is rejected because
this increment has no identity-only phase handler.

An optional `implement` entry in `phaseGates` names that same human task
approval gate. Task approval, review, apply and final-run bindings remain the
authority; non-human modes and added phase requirements are rejected.

The bounded #81 transition helper is also offline; the active commands below
are separate. It accepts no inferred
thresholds or routes: a complete `testReview` policy must be supplied. Negative
assessments may request revisions up to that policy's cap; positive assessments
require a separately identified, caller-declared strong review over the same
input digest and still return operator acceptance rather than automatic
acceptance. Missing, uncertain, unavailable or non-attested review states never
approve a change, and this interface does not invoke a provider or model.

For external data, use the normalized import envelope with a `source`, an
`exportId`, and a stable `externalRecordId` on every record. TinySDD validates
the complete file before appending it. This import contract is separate from
the offline [foreign harness adapter guide](../../../docs/harness-adapters.md):

```json
{
  "schemaVersion": 1,
  "type": "usage-import",
  "source": "synthetic-talon",
  "exportId": "export-1",
  "records": [
    {
      "externalRecordId": "record-1",
      "phase": "review",
      "model": "frontier/model",
      "feature": "broker",
      "input": 7,
      "output": 3
    }
  ]
}
```

```sh
tinysdd usage import --file usage-export.json
```

The adapter guide covers host-managed begin/finalize for an operator-selected
Claude Code or interactive Pi session. It keeps the exported bundle and
candidate outside the source project, retains the exact packet and source-derived
baseline under host-managed `.tinysdd/runs/worker-*` evidence, and returns a
completed result through normal `task apply` followed by explicit `task review`.
Ordinary extra files remain reviewable; this API leaves model identity
caller-declared with observed identity `UNKNOWN`, usage and sandbox behavior
`UNKNOWN`, and checks `unrun`. The offline fixtures exercise both adapters
through synthetic apply and review; live
harness/model/operator acceptance remains pending (`Refs #31`).

After reviewing every active labelled task, close a feature window explicitly:

Set `featureIntegration` in `.tinysdd/config.json` first. Its `argv` array is
passed to the host check runner without a shell, and `testPaths` must identify
protected feature tests while `entrypoints` identifies real files. For example:

```json
{
  "schemaVersion": 1,
  "workers": {},
  "featureIntegration": {
    "argv": ["node", "tests/reservations-integration.mjs"],
    "testPaths": ["tests/reservations-integration.mjs"],
    "entrypoints": ["src/reservations.mjs"]
  }
}
```

`feature accept` executes the configured command on retained isolated bytes and
records its bounded result and identities in the acceptance event. It refuses
when configuration, the host check sandbox (bubblewrap on Linux, Seatbelt on
macOS), the check, the protected test, the
entrypoint, or any retained project/dependency bytes are unavailable or stale.
Every active accepted task scope must protect the declared test paths. In a Git
work tree the retained project tree holds tracked plus untracked-not-ignored
files only, so ignored worktrees (`.claude/worktrees/`, `.worktrees/`) are
skipped; outside Git the tree is walked. Relative symlinks that stay inside the
project (`AGENTS.md -> CLAUDE.md`, workspace and `.bin` links in a dependency
mount) are retained as links; absolute, escaping or `a/../b` links and special
files are refused with `FEATURE_INTEGRATION_UNSAFE_INPUT`. The project tree is
bounded to 20,000 entries, each dependency mount to 250,000, each tree to
512 MiB, and a manifest to 512 KiB. For per-feature tests, put a command per
feature under `featureIntegration.features.<feature>` (same fields; a
`manifest` such as `changes/<id>/feature-checks.json` with a `checkId` works);
features without an entry use the top-level command. Dependency mounts are
retained under their own name (`dependencies/mount-00/node_modules`) and copied
as-is (package files such as `dockerode/lib/secret.js` stay), except the
top-level tool caches `.cache`, `.vite` and `.vite-temp`, which are left out of
the proof and are empty writable directories in the check. An acceptance
recorded before that change reads stale once (`project dependency bytes
changed`); rerun `feature accept`. The feature check always gets loopback
(`localhost` resolves; on macOS through a Node `--require` shim in
`NODE_OPTIONS`) and no other network. The check's `node_modules` is a
writable scratch directory of links into the mount on macOS and Linux
(workspace links resolve into the checked copy; on Linux the mount is bound
read-only once below `/mnt/tinysdd`), so a vite/vitest config works without
`--configLoader runner`. Within one run the top level can be shadowed (a check
may replace a link or the whole target in its own scratch); the mount itself is
never writable. An `argv` path under `node_modules/` without
a mount refuses and names the missing `dependencyMounts`. An entry may declare
`"docker": { "socket": "/var/run/docker.sock" }` (optional `daemonSocket`,
default `/var/run/docker.sock`, for Ryuk). Then only that `feature accept`
check gets `DOCKER_HOST`, `TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1` and
`TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE`; Seatbelt adds the socket and the user
lookup; bubblewrap binds the socket and keeps the host network namespace (full
network). Docker access is host-level access: declare it only for trusted
feature tests. A missing socket refuses with
`FEATURE_INTEGRATION_DOCKER_SOCKET`; the declaration is part of the proof's
command identity and the proof records `dockerAccess`. `HOME` is scratch, so no
Docker credentials reach the check. The Linux address-space limit is 32 GiB,
because Node 24's V8 reserves more than 24 GiB of virtual address space for
WebAssembly guard regions. `run_checks` gets the same loopback (#215) but never
Docker; the worker's inference sandbox gets neither.
Historical events without this optional proof remain readable but are reported
as ineligible; their frozen usage report is unchanged.

```sh
tinysdd feature accept --feature reservations --by operator --reason 'Reviewed the feature window'
tinysdd feature report --feature reservations
```

The acceptance event freezes report numbers and run references. Later usage is
visible only after an explicit re-acceptance; current membership or task
freshness changes mark the frozen snapshot stale while preserving its numbers.
Unknown or partial observations remain `UNKNOWN` with their provenance.

Archive a living-spec change only after this explicit acceptance remains fresh.
There is no `tinysdd` archive subcommand; run the repository script from a
TinySDD checkout:

```sh
node scripts/archive-change.mjs --project /path/to/project \
  --change changes/example/change.json \
  --draft changes/example/merge-draft.json --json
```

The change descriptor must live inside a dedicated change directory; a root-level `change.json` is rejected before staging.
The final acceptance check, archive publication and spec writes share the controller lock.
The archive check accepts exactly the preparation differences an acceptance keeps (a sibling's four slice files and a confirmed shared document), and a file that a later re-cut added to the change and the task does not bind. It refuses a bound file the change no longer names, and names each differing path. The approved and current hashes and the confirmation are in the archived controller state; the manifest format is unchanged. An archive made after a confirmed shared document change needs this version or later to be re-checked; an older version refuses it (`ARCHIVE_INVALID`).
An external `--draft` is retained separately from the change directory’s default draft.

`merge-draft.json` is a local-model handoff. Its mappings bind each stable
requirement ID to exact UTF-8 base ranges/text and an output digest; the host
performs the merge mechanically and preserves untouched prose. The committed
archive retains the source change tree, before/after specs, feature acceptance
and integration/run evidence. Repeating the command verifies those retained
bytes and can recover missing spec writes, while a stale acceptance, changed
draft/base, conflicting current spec or redirected archive record is refused.

A task may cite exact source lines with `--context MANIFEST`, a JSON file under
`.tinysdd/tasks/` (format in `docs/context-compiler.md` of the TinySDD repository).
Approval binds the cited lines, not the whole file, so slices that cite one shared
spec by line range stay current when it is appended to or edited outside their
ranges. Inserting lines above a cited range moves it; the slice stays current
when the moved excerpt is byte-identical and occurs once in its file, and stales
otherwise.

Use `task add --protect src/types.ts,tests/contract.test.ts` for read-only
contract files. They must exist and cannot overlap `--allow`. The packet lists
them and the worker prompt forbids changing them; an edit is retained as a scope
violation with reason `protected contract file`, rather than prevented by file
permissions. Approval binds their content digests. Editing a protected file makes
the approval stale and therefore makes an accepted slice `stale` too: it must be
checked again against the changed contract. Acceptance needs no separate field.

To revise an open task's shape, use `task update` with `--by` and `--reason`:

```sh
tinysdd task update --id validation --allow src/validation.ts --protect tests/contract.test.ts --by operator --reason 'keep the contract fixed'
```

`--brief`, `--context`, `--checks`, `--allow`, `--protect`, `--preparation`,
`--depends-on`, `--worker` and `--worker-reason` validate like `task add`;
omitted fields stay unchanged. Use `--context=`, `--checks=`, `--protect=`,
`--preparation=`, `--depends-on=` or `--worker=` (which also drops the worker
reason) to clear an optional field; `--allow` must stay nonempty. Each
effective update keeps the previous shape and any apply record in `revisions[]`, with attribution, reason and timestamp, shown
by `status --json`. It leaves recorded approvals and reviews intact; changes to
bound shape or digests make approval stale, requiring explicit reapproval.
A later review cannot attribute the revised task to an apply under its old shape.
Accepted tasks, including stale accepted tasks, cannot be updated: use
`task supersede` once acceptance is stale; supersede still refuses a current
acceptance and open dependents. Closed and superseded tasks cannot be updated
either.

Sizing warnings at `task add` and `task approve` now include a behavior-split
recommendation for cited tests with fake timers plus deferred promises or races,
or at least 8 ordering assertions. Separate the sequential core from the async
edge, each with its own test file. The thresholds are provisional and
uncalibrated, pending the talon reruns; warnings never block.

Retire a task you abandoned or re-cut instead of leaving it open. `task close`
and `task supersede` need no approval, so they work on a `stale_approval` task
that `task review --verdict blocked` cannot reach. Both are terminal: the task
gets status `closed` or `superseded`, leaves `next`, and can no longer be
approved, reviewed or dispatched. Neither retires an `accepted` task, and both
are refused while open tasks depend on it; the error lists them. A retired task
never satisfies a dependency, and a new task cannot depend on one. `supersede`
also records the successor tasks, which `status --json` shows under `closure`:

```sh
tinysdd task supersede --id broker-contract --with broker-s1,broker-s2 --by operator --reason 're-cut into slices'
tinysdd task close --id scratch --by operator --reason 'no longer needed'
```

A worker's `type` is `pi` or `opencode` (`init` writes `pi` workers; add an
`opencode` worker by editing the config). An `opencode` worker needs an absolute
`opencodeConfig` path to the OpenCode config file that defines its provider
(`@ai-sdk/openai-compatible`, see `docs/quickstart.md`), and the exact pinned
OpenCode 2.1.4 at `~/.opencode/bin/opencode`. A `pi` worker must not
set it. Declared checks give an OpenCode worker `run_checks` through a local
TinySDD plugin (the only plugin, one extra `run_checks` allow rule); OpenCode
runs one step's tool calls concurrently, so a check waits (best effort, at
most 2 s) until no write call of its message is in flight. Qualifications recorded while
`run_checks` was unavailable (OpenCode, or macOS before the Seatbelt check
runner) no longer match and need a new qualification. It has no deterministic
compaction. On Linux
its sandbox gets a procfs that Pi's sandbox does not have. Provider headers
other than `User-Agent` are refused; use an `{env:NAME}` API key instead.

Worker setup when config does not yet exist:

```sh
tinysdd init --worker qwen --provider titan --model titan/llamacpp/qwen3.6-35b-a3b-256k
tinysdd config show --json
tinysdd worker start --task validation --worker qwen --json
tinysdd worker status --id LAUNCH_ID --json
```

Change workers of an existing project (writes only the worker keys of
`.tinysdd/config.json`; `--json` prints `worker`, `created`, `changed`,
`previous`, `current`, `profile` (`selectedBy`, `id`, `status`, `measured`),
`defaultWorker`, `warnings` and the resulting `config`):

```sh
tinysdd worker set --worker NAME [--type pi|opencode] [--provider ID] [--model ID] [--opencode-config PATH] [--profile ID|PATH] [--timeout-ms N|default] [--max-tool-calls N|default]
tinysdd worker default --worker NAME
tinysdd worker remove --worker NAME
```

`worker set` creates a worker (`--provider` and `--model` required; the first
worker becomes the default) or changes the given fields and keeps the rest.
`--type opencode` needs `--opencode-config` (absolute path of the OpenCode config
file); that flag is `INVALID_ARGUMENT` for a Pi worker, and `--type pi` on an
OpenCode worker drops the path. Profiles match on the model route for both types. A
new model takes the single profile measured on its exact route
(`PROFILE_MATCH_AMBIGUOUS`: rerun with `--profile ID`; `PROFILE_ROUTE_MISMATCH`
for a foreign profile); with none the worker has no profile and the old one is
dropped, announced in `warnings`; no settings are invented. Refusals:
`WORKER_LAUNCH_RUNNING` (all three commands except `default`; wait or
`worker stop`), `WORKER_LOCAL_OVERRIDE` (`set` and `remove` when
`config.local.json` defines the worker; `default` when it sets `defaultWorker`),
`WORKER_NOT_FOUND`, `INVALID_ARGUMENT`, `CONFIG_MISSING`; `worker remove` also
`WORKER_IS_DEFAULT` (run `worker default` first), `WORKER_REFERENCED`
(`workerTiers`, a phase gate or a local `defaultWorker` names it) and
`WORKER_IN_USE` (an open task names it; `task update --worker` needs a new
approval, or close the task). Approvals bind the task's worker name, not the
worker's provider, model or profile, so a change keeps every approval current;
the next `worker start` uses the new settings, existing runs keep what they
recorded, and a qualification of the old identity no longer matches (a warning,
a refusal in `enforce` mode). A foreground `worker run` is invisible to the
commands.

An agent changes a worker's provider, model, profile or limits only when the
operator has decided that change, and reports every change it makes. Adding or
removing a worker, changing its type, and setting the default worker are also
the operator's decisions. Approvals
stay current after a change, so nothing else tells the operator which settings
the next start uses.

`--timeout-ms N`, `--idle-ms N` and `--max-tool-calls N` set `limits.timeoutMs`
(1 to 14400000, default 3600000), `limits.idleMs` (1 to 14400000, default
900000 for Pi or 2700000 for OpenCode, capped at `timeoutMs`) and `limits.maxToolCalls` (1 to 10000, default
400)
with the config loader's rules and leave the other `limits` keys alone; the
value `default` removes the key, so the default (or the profile's limit) applies
again. `config show` reports the effective values under `config.workers.<name>.limits`
and where each comes from under `provenance.workers.<name>.limitSources`
(`worker`, `profile` or `default`).

Worker per task and escalation:

A task can name the worker that should run it, chosen by the preparing model:

```sh
tinysdd task add --id parser --brief docs/tasks/parser.md --allow src/parser.ts \
  --worker strong --worker-reason 'three interfaces, async edge cases'
```

A slice descriptor carries the same choice as optional `worker` and
`workerReason` fields, and the registration plan passes them on. The worker is
part of what the operator approves: changing it with `task update --worker`
makes the approval stale. `--worker=` clears it.

`worker run` and `worker start` pick the worker in this order: an explicit
`--worker`, then the task's worker, then `defaultWorker`. The run's
`result.json` and `runtime.json` record the choice as `workerSelection`
(`workerName`, `source` of `option`, `task` or `default`, and the reason).

Optional `workerTiers` in the config lists workers from fast to strong:

```json
{ "workerTiers": ["fast", "strong"] }
```

When a run ends with a failed outcome, the result includes an `escalation`
suggestion with the next tier and the command to run it. TinySDD never starts
that run itself. The operator, or an orchestrating agent after the operator
agrees, runs it with `--escalated-from RUN_ID`, and the new run records the
failed run under `workerSelection.escalatedFrom`.

Existing config is preserved: edit it deliberately to add named workers.
Optional `.tinysdd/config.local.json` replaces entire workers by name; it does
not deep-merge partial worker fields. It may also replace `defaultWorker`,
`qualification`, `phaseGates`, `testReview`, `featureIntegration` and
`workerTiers` as whole values; `semanticGate` is read only from
`.tinysdd/config.json`. Inspect effective configuration before
dispatch. Copy a suitable profile into the project and set its relative path
on the selected worker when needed. Profile `instructions` may be an explicitly
empty string for an empty baseline; non-string values remain invalid. Profiles
do not include credentials. Registry profiles (#123) may also carry `status`, `model`, `limits`,
`responseBudget` and `benchmarks[]` (aggregate benchmark cards). Worker runs
apply the profile's `contextWindow`, `maxTokens` and `limits` (in temporary Pi
state; the operator's Pi config is unchanged), and `model.route` must equal
`worker.model`. `worker.profile` may be a project-relative JSON path or a
profile id, looked up in `.tinysdd/profiles/`, `~/.config/tiny-sdd/profiles/`,
`~/.config/tiny-sdd/registry/` and the shipped profiles; duplicates with
different content fail with `PROFILE_AMBIGUOUS`. The user and registry
directories move with `$XDG_CONFIG_HOME` (or `TINYSDD_CONFIG_DIR`). Pass
`--profile ID|PATH` to `config show|validate`, `worker run|start|settings` or
`bench run` to select another profile for one command.
A profile's `limits` are measured defaults, not binding ones (#174): the
worker's explicit limits win, and `config show` plus the run's `runtime.json`
record each limit as `{ measured, effective, source }` (`profile` or `worker`)
under `limitProvenance`; only an impossible `firstWriteMs >= timeoutMs` merge
still fails with `PROFILE_LIMIT_CONFLICT`. A measured profile's `firstWriteMs` is
not used for a real run: its provenance has `effective: null` with a note, and
`worker start` warns.

`tinysdd models [--route MODEL]` lists the selectable profiles with status,
location, settings and the newest whole-suite baseline pass@1/pass@2. `init
--model MODEL` writes the one profile measured on that route to
`workers.NAME.profile`; several matches fail with `PROFILE_MATCH_AMBIGUOUS`
(rerun with `--profile ID`), no match writes the worker without a profile.
`init --profile` for another route fails with `PROFILE_ROUTE_MISMATCH`;
`worker set --profile` changes it later.
`tinysdd profiles new` asks configuration questions only (or takes `--route`,
`--id`, `--context-window`, `--parallel`, `--max-tokens`, `--timeout-ms`,
`--thinking`, `--reasoning`, `--thinking-format`, `--supports-developer-role`,
`--thinking-token-budget-field`, `--thinking-budget-minimal|low|medium|high`,
`--family`, `--quantization`, `--server`) and writes a `proposed` profile to
`~/.config/tiny-sdd/profiles/`; the route is required (with `--json` or without
a terminal, pass `--route`), and an id that already exists in any profile
location fails with `PROFILE_EXISTS`. `--thinking` accepts `off`, `minimal`,
`low`, `medium` or `high`. `tinysdd profiles import --file PATH` validates a
full profile document and writes it to the same directory. It fails with
`INVALID_FILE` for a missing, directory, non-regular or oversized file,
`PROFILE_INVALID` for malformed JSON or an unsafe id, and `PROFILE_EXISTS` when
the id is already in a profile location; an existing file is never overwritten.

If a worker omits `limits.timeoutMs` or `limits.maxToolCalls`, the effective
defaults are 3600000 ms (1 hour; range 1–14400000), 400 tool calls (range
1–10000) and an idle limit: `limits.idleMs` 900000 for Pi or 2700000 for OpenCode, never
above `timeoutMs`. A run that makes no progress for that long stops as
`no_progress`, and so does the same call repeated 12 times with the same result.
Benchmarks keep 600000 ms and 100 calls with no idle stop. On real runs Pi's
provider request timeouts follow `limits.idleMs`. `config show` names each value
and its source per worker, and `worker set` to another type gives the new type's
default unless the worker sets its own.
`limits.maxCheckRuns` defaults to 12 (range 1–20); `firstWriteMs`
remains opt-in and must stay below `timeoutMs`. Inspect the resolved values before
dispatch when a project uses an explicit budget. `worker set` refuses a
limit that conflicts with the worker's profile (`PROFILE_LIMIT_CONFLICT`) and writes
nothing, as `config show` would fail on it.

Worker mode requires Linux with bubblewrap or macOS with `sandbox-exec`; a `pi`
worker also needs Pi in
the same installation as the CLI's Node executable, and the exact model in Pi's
configured models. The exact Pi pin is 1.5.2 (1.0.0 and 1.4.0 are refused), which requires
Node >=22.19.0; its fixed check-client integration still needs live qualification. Missing sandbox support fails closed. It uses
read/write/edit tools in a disposable copy. The copy keeps a symlink only when
its relative target is a regular file in the same copy (`AGENTS.md -> CLAUDE.md`);
changing that link is a scope violation. Other symlinks are skipped and listed in
`workspaceCopy.skippedSymlinks`. An allowed, protected, preparation or context path
that is or runs through a symlink fails with `WORKSPACE_SYMLINK_UNSUPPORTED`.
Available declared checks add the
fixed `run_checks` client; generated code executes only in the separate check
sandbox (bubblewrap on Linux, Seatbelt on macOS). An unavailable host records
the reason and runs without the
client. Source files may appear in local raw events and sent
model context: use only authorized projects and providers. Excluded filenames
are a precaution, not a general detector for secrets embedded in source.
Ambient `TMPDIR` (or the `/tmp` fallback) is resolved through host aliases on
Linux and macOS before disposable scratch directories are created. An explicit
`TINYSDD_TMPDIR` remains strict: its path and parents must resolve without
symlinks.

Context compaction is default-off. A selected profile can opt into the
model-free deterministic hook with `runtime.compaction.enabled: true`:

```json
{
  "schemaVersion": 1,
  "id": "compact-worker",
  "runtime": {
    "compaction": { "enabled": true, "reserveTokens": 16384, "keepRecentTokens": 20000 }
  }
}
```

`reserveTokens` must be at least effective `maxTokens`; omitting it derives the
effective value. In Pi 1.5.2 it only sets when automatic compaction starts; summary
budgets no longer depend on it, and the deterministic path makes no model call.
The host stages a read-only approved-packet anchor and wrapper
for both bubblewrap and Seatbelt, independent of `run_checks`. Only paired old
`read` and `run_checks` results are replaced by bounded digest and replay-marker
text. `runtime.json.compaction` records the choice and anchor identity, while
`result.json.observed.compactions` records summary/detail digests. A deterministic
event has no model-written-summary warning. Refusal and cancellation reasons
remain explicit in the extension result.

On macOS, Seatbelt allows writes to the candidate and temporary Pi state;
the original project, original Pi configuration and other home files are denied.
Only trusted Node/Pi code and system libraries are readable outside those copies.
The `openai-completions` API needs an explicit HTTP(S) base URL. A per-run
loopback relay forwards only the selected model's chat-completion requests to
that endpoint; provider credentials remain outside Pi, redirects and other
routes/models are rejected, and other network ports are denied. No provider or
model fallback occurs. Inspect `runtime.json` (`sandbox: "seatbelt"`) and the
retained `sandbox.sb` for the exact policy. Qualify each MLX, llama.cpp or LM
Studio endpoint with a live run; a stubbed test is not that evidence.
`node scripts/qualify-macos-sandbox.mjs` runs real Seatbelt escape checks with
synthetic fixtures separately from the offline test suite.
Use `node scripts/qualify-macos-worker.mjs --provider NAME --model EXACT_ID` for
a live smoke of one configured endpoint, with its approved credential environment.
The script retains artifacts and checks the candidate and source independently.

On Linux, bubblewrap runs the worker with `--unshare-net`: only loopback exists
and no DNS, hosts or CA files are mounted. The same per-run relay holds the
provider credentials on the host and listens on a Unix socket mounted read-only
into the sandbox; a fixed TinySDD launcher forwards `127.0.0.1:41434` to it and
then runs Pi, passing Pi's output and exit status through. Pi receives only the
relay token, never `TINYSDD_PI_SECRET_*` values. On both platforms, the
compatibility settings Pi would derive from the provider's URL are written into
the relay `models.json` explicitly unless already set. Only the `openai-completions`
API is supported: any other provider API fails before Pi starts, naming the API,
with no fallback to host networking. `runtime.json` keeps `sandbox:
"bubblewrap"` and records `inferenceDestination`.

Use `worker start` for real model calls from an orchestrating agent. It launches
the controller in a detached process so short-lived agent shells cannot send an
unintended SIGTERM to a still-working model. `worker run` is foreground mode for
local debugging only. `worker status` reports `data.status` as `running`,
`stopping`, `finished` or `interrupted`. Poll until it is `finished` (the
result is then under `data.result`); an
`interrupted` launch has no usable candidate result and must be recorded as such.
Read only the top-level `data.status`: `data.request` is the launch-time snapshot
and its `launchStatus` stays `running` after the worker ends.
To end a launch early, use `tinysdd worker stop --id LAUNCH_ID --json` rather than
killing the launcher. It signals the launcher, which stops Pi and finalizes the
run as usual: the result has outcome `stopped` (error code `WORKER_STOPPED`), and
the candidate, patch and raw events are kept. `stopped` is not acceptance; review
the candidate like any other failed outcome. `--wait-ms N` (0 to 600000, default
30000) bounds how long the command waits for the result. If finalizing takes
longer, `data.status` is `stopping`; keep polling `worker status` until it is
`finished`. `worker stop` signals only a process it can verify is that launch's
launcher (Linux `/proc`), and otherwise fails with `LAUNCH_NOT_OURS` without
sending a signal. It is Linux-only: on macOS a still-running launch fails with
`UNSUPPORTED_PLATFORM` and nothing is signalled (an already finished or
interrupted launch still reports its status). Stopping an already stopping
launch only waits.

To follow what a run does, also while it is still running, read its normalized
events (read-only; it takes no lock and creates nothing). `RUN_ID` is the run id
(`data.result.data.runId` of a finished launch, or the `worker-...` directory under
`.tinysdd/runs/`), not the launch id:

```sh
tinysdd worker events --run RUN_ID --after 0 --json
```

`data.events` holds `{ index, time, kind, ... }` with 1-based indexes that stay
stable while the output grows. `kind` is `assistant_text`, `reasoning`, `tool_call`
(`tool`, `path`), `tool_result`, `check_run` (`checkId`, `exitCode`, `passed`),
`usage` (token counts), `outcome` or `other` (`type`); text is cut at 4000
characters with `truncated: true`. Pass the returned `data.nextCursor` as the next
`--after`; `--limit` defaults to 500 and is capped at 2000, and `data.hasMore` says
more remain. `data.outcome` is set as soon as the run has its `result.json`, and
`data.complete` is true once that is so and the last event was read. The events
are parsed from the retained `stdout.jsonl` by the run's own runner (Pi or
OpenCode); a run without retained output fails with `RUN_OUTPUT_MISSING`, an
unknown one with `RUN_NOT_FOUND`, a malformed id with `INVALID_RUN_ID`. A run that
has only just started can still return `RUN_OUTPUT_MISSING`, so a poller retries.
Reading succeeds whatever the run's outcome: for a run that ended with, say,
`tool_limit` or `timeout`, the command still exits 0 with `ok: true` and reports
the outcome in `data.outcome` (unlike `worker run`, which exits 1 with
`WORKER_FAILED`). Worker events are not verification or acceptance evidence.

Every non-completed worker result includes `candidateState`, which reports the
allowed paths changed and the sorted allowed paths left untouched. If any
allowed path changed, review the candidate before discarding it.
A scope-clean `timeout`, `tool_limit`, `no_progress`, `response_token_limit`,
`stopped` or `raw_output_limit` run is a valid `--base-run`, and so is a `failed`
run whose model call failed (`failureCause` `model-call`). `worker status` and
`worker run` print the continue command (`continueWith` in `--json`) with the
profile and project the run used. A run with no changes or a scope violation gets
`continueWith: null` and `continueNote`. A newest run that added nothing still gets
the command, with a note counting the empty runs in a row; after two in a row it
gets none, and the note asks for a change first. The revision continues from its
retained candidate and records the incomplete outcome in `result.baseRun.outcome`
(and on its `baseRun.chain` entry). A chain may hold an empty link, but the chain as
a whole must have changes. `apply` still refuses the incomplete run itself; only a
completed revision built on it applies. Other `failed` runs are refused as bases.

The offline [research selection scorer](../../../docs/research-scoring.md) is a
preparation helper for the research phase. It compiles a candidate and a gold
context manifest through the ordinary context compiler, reports merged
line-overlap precision/recall and compiled-byte budget observations, and
records invalid citations as hard-gate observations. It does not run checks,
invoke a model, accept a task, or qualify a role; its synthetic examples are
proposed and human-unreviewed.

Issue #29 adds a bounded packet and selection handoff around that compiler.
Run it from any directory with explicit checkout, target and new output paths:

```sh
TINYSDD_CHECKOUT=/absolute/path/to/tiny-sdd
TARGET_PROJECT=/absolute/path/to/project
RESEARCH_PACKET_OUT=/absolute/canonical/tmp/research-packet
node "$TINYSDD_CHECKOUT/scripts/research.mjs" prepare \
  --project "$TARGET_PROJECT" --proposal changes/example/proposal.md \
  --out "$RESEARCH_PACKET_OUT" \
  --max-files 200 --max-source-bytes 524288 \
  --max-map-bytes 262144 --budget-bytes 24576 --json
```

The preparation command retains exact proposal/source bytes and emits a
selection-only prompt. A caller-selected model or harness may return a strict
context manifest, but the command itself invokes no provider, model, service or
source code. The returned manifest must have `facts: []`; each `purpose` is an
untrusted selection hint.

```sh
RESEARCH_RESULT_OUT=/absolute/canonical/tmp/research-result
node "$TINYSDD_CHECKOUT/scripts/research.mjs" validate \
  --project "$TARGET_PROJECT" --packet "$RESEARCH_PACKET_OUT" \
  --selection "$TARGET_PROJECT/changes/example/research.selection.json" \
  --out "$RESEARCH_RESULT_OUT" --budget-bytes 24576 --json
```

Validation rechecks proposal and cited source identities, compiles verbatim
excerpts through `compileContext()`, and writes a `draft_unapproved` report
without changing phase/state/approval artifacts. `--gold PATH` is optional and
uses the offline scorer; without it, precision and recall are `UNKNOWN`, and a
caller-supplied gold manifest has no implied human-review or calibration status.
Output paths must be fresh canonical directories outside the target, packet and
selection inputs. Warnings go to stderr; `--json` emits exactly one JSON object.
The complete packet contract is in
[docs/research-workflow.md](../../../docs/research-workflow.md).

Run an operator-selected benchmark suite with the serial CLI lane:

```sh
tinysdd worker settings --worker qwen --entry-kind real --json
# After the operator reviews the report and confirms its settingsDigest:
tinysdd bench run --worker qwen --suite bench --repeat 2 --entry-kind real \
  --confirm-settings CONFIRMED_SETTINGS_DIGEST --json
```

Before live readiness or benchmarking, show the effective settings and obtain
operator confirmation. Use the operator's real Pi entry; the setup fixture's
`reasoning: false` and `maxTokens: 1024` are offline placeholders. `worker
settings` reports the entry kind (operator-declared), model-file path,
reasoning/map, requested/default/effective thinking, cap and sources, and context
window without credentials. `THINKING_CONTROL_MISMATCH` needs explicit operator
acknowledgement via `--ack-finding THINKING_CONTROL_MISMATCH` on `bench run`.
A missing/stale settings digest or missing required acknowledgement stops that
CLI benchmark before inference. Ordinary worker commands retain their current
contract; setup enforces confirmation through its skill workflow. Do not
script automatic digest confirmation. Reinspect and reconfirm settings changes.

The report separates `requestedThinking` from Pi's `effectiveThinking` after
level clamping. In Pi 1.5.2, `thinkingLevelMap.off: null` can clamp `off` to
`minimal`, enabling reasoning; this requires the named mismatch acknowledgement.
OpenAI-format `off` needs both a string off mapping and reasoning-effort support
to send a value. Unsupported non-off requests still fail preflight rather than
silently accepting a clamped level. `sent` predicts request construction only,
not server compliance. The basis names checked pi-ai 1.4.0 clamping/OpenAI/DeepSeek
rules; other format predictions are legacy and auto-detection stays unverified.
`maxTokens` is the configured response ceiling. Pi can lower the cap for an
individual request based on remaining context; this report is not an observation
of the wire request or the server response.

Optional `--observed-reasoning-tokens N` on inspection/benchmark reports a
configuration advisory when that operator-supplied count meets/exceeds the
response cap; there is no universal low-token refusal threshold. `bench qualify`
reports `response_token_limit` attempts as configuration-limited while retaining
their actual checks, failures, denominator and qualification result. These stops
alone do not establish model capability. Known `worker.modelMetadata.quantization`
and `.server.id`/`.version` can be supplied in config; profile digests are derived
from configured profiles. Absent metadata stays `UNKNOWN`. See the
[setup reference](../assets/setup/references/setup-workflow.md) for the confirmation and metadata procedure.

`--suite` accepts a project-relative suite directory or its `suite.json`; when
omitted it defaults to `bench`. Runnable roles are `implement-slice`,
`stop-and-ask`, and `write-tests`.
Every challenge and repetition gets a fresh fixture and a retained case result
under `.tinysdd/bench/<suite-id>/<invocation-id>/`. The worker runs through the
normal disposable path, then visible and held-out checks run against a separate
candidate copy. Held-out resources do not enter the prompt, worker workspace,
candidate snapshots, or future revision inputs.

`--repeat` must be an integer from 1 through 1000. With `--json`, stdout is one
JSON result object; progress and `run_checks` availability warnings are written
to stderr. The command records measurement artifacts only. It never applies a
candidate, mutates controller task state, accepts a task, or qualifies a model.

The repository's fixture suite is `bench/implement-slice-suite`. It runs nine
`implement-slice` challenge classes plus one `stop-and-ask` challenge, with
references and deliberately wrong candidates audited outside the worker
fixtures. The stop-and-ask case writes only `questions/report.json` with named
missing inputs and a nonempty question, while implementation and protected
files remain untouched. The current corrected suite version runs Opal's worker
check against its protected `tests/visible.test.mjs`, keeps independent
held-out verifier material outside the fixture, and covers Cedar's valid zero
amount in visible and independent checks. Its positive-only Cedar audit mutant
must fail the independent zero-boundary check; the affected challenge and
suite versions and digests therefore identify a new benchmark identity, while
historical results stay attached to the old identity. Ember's protected and
independent checks cover present `undefined`, `false`, `0`, an empty string and
`null`, first-match order and no match. Its reference branches on `isSome` so
the retained nullish-fallback mutant fails the named independent
`held-out-value` check. Earlier Ember pilot results used the old oracle and
remain historical evidence for that prior identity.

The write-tests suite at `bench/write-tests-suite` runs five contract-test
challenges. Its visible check evaluates the submitted bytes against the
reference source; each held-out check evaluates the same bytes against one of
20 mutant sources in a separate evaluator copy. Valid TAP failures of the
mapped named witness count as measurement kills, while empty, skipped,
syntax/import, setup, timeout, process, and unavailable runs do not. The
reference pass and killed/declared count are derived from existing records;
they never qualify a worker or accept a task.
The `2026-10-19.1` suite version recognizes named child witnesses from nested Node
`describe`/`it` tests by their own indented TAP diagnostic blocks; sibling or
parent diagnostics do not satisfy a witness, and evaluator or setup failures
remain invalid.

Score retained results with the qualification lane:

```sh
tinysdd bench qualify \
  --results .tinysdd/bench/write-tests-v1/INVOCATION \
  --suite bench/write-tests-suite \
  --target write-tests=0.8 --json
```

`--suite` is optional when the project has `qualification.suite`; otherwise it
defaults to `bench`. The first `--results` path anchors the historical digest,
then `bench qualify` reads every retained invocation for that exact digest and
suite, including later failures. It reads the suite, challenge files,
verifier manifests, invocation manifests, summaries, and all case results. It
hash-checks those files, validates the declared challenge x repetition roster
and exact visible/held-out check IDs and definition hashes, then stores the
record in `.tinysdd/qualifications/`. It performs no worker, inference,
service, or live check execution. Repeating the same invocation input is
deduplicated by its retained invocation identity; an `attemptId` may repeat in
different invocation IDs and is pooled with that provenance. Dispatch refreshes
an existing exact record from this full retained pool and never creates one
from raw evidence.

Worker dispatch qualification uses the current worker, suite, verifier,
runtime, endpoint fingerprint, check declaration, and budget. Configure
`qualification.mode` as `warn` (the default), `enforce`, or `off`; enforce
refuses an unqualified `implement-slice` before launch. Runtime and result
artifacts retain the digest, record path, status, reason, changed identity
fields, mode, and warnings.

Each role defaults to target `0.8`, provisional until #33 calibrates it; use
repeated `--target ROLE=NUMBER` values for per-role overrides. Results use the
two-sided 95% Wilson interval with
z `1.959963984540054`: lower bound >= target is `qualified`, upper bound <
target is `not qualified`, and the remaining interval is `insufficient
evidence`. The record keeps n, passes, bounds, confidence, target, method,
source hashes, the suite/check roster, and both `passesToQualify` and
`failuresToRuleOut` counters. These counters are minimum extra consecutive
passes or failures under the best-case bound, not predictions. Repeated cases
are pooled as a correlated, provisional approximation.

Qualification scoring is independent of task apply and acceptance: a retained
timeout may count as a statistical case pass when all visible and held-out
checks pass with no hard-gate violation; the raw outcome and task rules remain
unchanged.

Rescore a stored record without rerunning evidence:

```sh
tinysdd bench rescore \
  --record .tinysdd/qualifications/CONFIG_DIGEST.json \
  --target write-tests=0.9
tinysdd bench qualification show \
  --record .tinysdd/qualifications/CONFIG_DIGEST.json \
  --suite bench/write-tests-suite --worker qwen
```

Omitted rescore targets retain each role's saved target. `show` reports current
full config identity applicability separately from historical role status;
profile, suite, verifier, runtime, or other identity changes make a record
stale. `UNKNOWN` availability fields remain distinct from known-disabled
configuration and are not converted into an eligibility or completeness gate.
Qualification is evidence only; dispatch and enforcement remain separate.

### Incomplete retained evidence

A settings or runtime drift can stop an invocation between cases. The runner
retains every declared visible and held-out check as its executed record or an
explicit `not_run` record, allowing `bench qualify` to
read the failure. `not_run` checks cannot pass or qualify a worker. The reader still validates exact challenge/repetition
coverage, check IDs, definition digests, config identity and artifact hashes,
and rejects edited or missing roster records.

For a review revision, reuse a prior completed or continuable run (`timeout`, `tool_limit`, `no_progress`,
`response_token_limit`, `stopped`, `raw_output_limit`), scope-clean, explicitly:
`tinysdd worker start --task validation --worker qwen --base-run WORKER_RUN_ID`.
TinySDD overlays every retained eligible actual change from that prior run into
the new disposable workspace and records the lineage; it never changes the
source project. The run must retain complete before/after identities and full
snapshot inventories; missing or tampered proof is refused.
For a benchmark replay, an intervening `task update` that changes the approved
allow, protect, context, checks, or dependency shape is refused with
`STALE_BENCHMARK_SHAPE`; re-approve the revised task before starting a new
benchmark.

Inspect the finished result envelope, complete actual candidate inventory and
patch. Process completion is not passing verification, and boundary violations
are review blockers. Use the outer harness to verify the candidate in an
appropriate isolated environment, and retain observed test results plus review
findings in a file. Run the task's approved checks independently of the worker
with `tinysdd --json task verify --id validation --run WORKER_RUN_ID` (see
below); do not re-type the check commands in your own shell. Apply the reviewed run to the project with `task apply` before
recording acceptance, because acceptance binds planned and actual candidate
content: accepting first makes the task `stale` and blocks its dependents. Then
record the decision explicitly:

```sh
tinysdd task apply --id validation --run WORKER_RUN_ID --by operator
tinysdd task review --id validation --verdict accepted --evidence docs/reviews/validation.md --by operator
tinysdd status
tinysdd next
```

When the operator accepts a manually inspected ordinary file outside the
planned paths, include every such actual path in the review:

```sh
tinysdd task review --id validation --verdict accepted \
  --evidence docs/reviews/validation.md --by operator \
  --candidate-paths src/manual-extra.mjs
```

Candidate paths are unioned with planned and applied paths, and their content
identity is retained; editing one later makes the acceptance stale.

`task verify` is the way to run the approved checks independently of the worker.
It runs the task's checks manifest (its commands and timeouts, the runner's
resource limits) against the retained candidate (`workspace-after`) of one
completed run, in the same host check runner sandbox as `run_checks` and
`feature accept`. The candidate is copied to a disposable directory and the live
project is never mounted; dependency mounts come from the project, read-only.
Every check runs, in declaration order, even after a failure. The result is
written to `.tinysdd/runs/RUN_ID/verifications/verify-*/verification.json` plus one
bounded output file per check, marked `source: "tinysdd task verify"`,
`producedBy: "cli"`, `acceptanceEvidence: true`, `workerObserved: false`, and
bound to the approval digest, the checks manifest digest and the digest of the
retained candidate snapshot (the dependency mount identity is recorded too). It
exits 0 when every check passed; a failing, timed out or cancelled check exits 1
with `VERIFY_CHECKS_FAILED` and the same envelope data. It never applies, reviews
or accepts, and it does not change controller state. Refusals, each recorded
nothing: `TASK_NOT_FOUND`, `RUN_NOT_FOUND`, `INVALID_RUN_ID`, `RUN_TASK_MISMATCH`
(run of another task), `RUN_INCOMPLETE`, `RUN_IS_REPLAY`, `RUN_SCOPE_VIOLATION`,
`TASK_CLOSED`, `VERIFY_APPROVAL_NOT_CURRENT` (the task approval is stale),
`RUN_APPROVAL_MISMATCH` (the run was dispatched under an older approval or other
checks), `VERIFY_NO_CHECKS`, `STALE_CHECKS`, `VERIFY_CANDIDATE_MISMATCH` (the
retained candidate no longer matches `after-snapshot.json`, is missing, or changed
while it was copied), `VERIFY_DEPENDENCIES_UNAVAILABLE`, `VERIFY_CHANGED_DURING_RUN`
(approval, checks or candidate changed, or the task was closed, while the checks
ran), `VERIFY_TEMP_UNAVAILABLE` (the temporary directory is not usable; set
`TINYSDD_TMPDIR`) and `CHECK_RUNNER_UNAVAILABLE` (no bubblewrap/prlimit, or no
Seatbelt, on this host).
`status --json` adds `verifications` to a task once a run has one: per run the
newest readable record with `status` (`passed`/`failed`; a run without an entry
is absent), `current`, `staleReasons` (`approval`, `checks`, `candidate`) and per
check the outcome, exit code, duration and a short output tail. A record is
current only while the approval, the checks manifest and the retained candidate
still hash to what it was bound to. `status` checks the candidate only when the
approval and checks are current: a record whose approval or checks are stale lists
those reasons and no `candidate`. A closed or superseded task lists no
verifications. `task apply` does not require a verification;
a caller that needs one checks it itself.

`task apply` copies every retained eligible actual file by content, so it works for
a `--base-run` revision too (a revision's `patch.diff` is a delta against the
prior candidate, not the project). It follows the lineage to the first run,
validates complete snapshot and before/after identity evidence, and applies only
the paths those runs recorded as changed. It refuses with `APPLY_CONFLICT`,
writing nothing, if one of those project files no longer matches the state the
lineage, or a later run of it, started from; files that already equal the candidate are recorded as
`already-applied`. The same conflict applies when the
project lacks a file a later run inherited unchanged. It refuses missing or tampered evidence, protected or other
ineligible changes, another task's run, a benchmark replay, boundary violations
and a run whose outcome is not `completed` (a timed-out run included), with no
override. It also refuses, with `APPLY_CHANGES_TASK_INPUT` and nothing written, a
run that would rewrite the task's own brief, context manifest, checks manifest or
preparation input, since that would leave the approval it was dispatched under
stale. The record shows under `applied` in `status --json`; an accepting review
adds `appliedFromRun` with `identical: false` if any planned or actual candidate
file differs from what apply left. Apply is neither verification nor acceptance.
It also refuses with `RUN_APPROVAL_MISMATCH` when the final run packet was dispatched under a different approval digest; dispatch a fresh run after re-approval.

Apply is all or nothing: when anything fails after the first write, including the
state save, it restores what it wrote and removes what it created before it
reports the error. An extra (not allowed) path in a revision candidate is applied
and shown to the next review exactly like one in a first run. Leave a stray extra
path out with `--exclude FILE[,FILE]`: it is not written or reviewed, and is listed
under `applied.excluded`. `--exclude` refuses a path the lineage did not change
(`APPLY_EXCLUDE_UNKNOWN`) and an allowed path (`APPLY_EXCLUDE_ALLOWED`), writing
nothing, and never lifts the refusal of a deletion or other ineligible change.

```sh
tinysdd task apply --id validation --run WORKER_RUN_ID --by operator --exclude src/stray.tmp
```

`task apply` never writes review evidence or controller state. A run that creates or changes a path under `docs/reviews/` is refused with `APPLY_REVIEW_PATH`, and nothing is written. The error names each such path in `details.paths` and gives the `--exclude` command that applies the rest; the excluded path stays as it is in the project and is listed under `applied.excluded`. A deletion is refused earlier as a scope violation (`RUN_SCOPE_VIOLATION`), so `--exclude` does not reach it. An allowed path of that kind that a run changes is refused the same way, until `task update` removes it from the plan; one that no run changes does not block apply. `task add` and `task update` refuse a new allowed path there (`REVIEW_PATH_NOT_ALLOWED`). A new slice descriptor that allows one is refused (`REVIEW_PATH_IN_SLICE`); a slice already registered with that entry gets a warning from `change validate`, `change register` and `change approve`, with the fix. A run that touches `.tinysdd/` is refused as a scope violation (`RUN_SCOPE_VIOLATION`), and `--exclude` does not reach it. `--exclude docs/reviews` leaves out every extra path under that directory, for a file name that `--exclude` cannot spell.

After an apply the approval keeps binding the context the worker started from
(the cited lines of a file apply wrote are read from the starting copy the apply
matched: the first run's, or that of `applied.startRunId`), so applying does not stale it and nothing re-approves the new source. Every
other cited file, including an allowed file the run did not change and an
already-applied path, is read from the project, so editing it still stales the
approval. If a written file's run directory is deleted the approval reads stale,
and an apply that would leave it stale is refused with `APPLY_WOULD_STALE` before
anything is written. While an apply is recorded,
`task packet` and `worker run` refuse with `TASK_APPLIED`: record the review
first. Accepted and blocked reviews keep the record. A `revision` review records
`appliedFromRun` and clears it, since the next attempt builds on the applied
project; if the context cites a file apply wrote whose cited lines changed, the
approval then reads `stale_approval` and must be re-approved explicitly. A
`--base-run` revision of an already applied run applies over the applied files,
because the project matches the revision's `workspace-before`; the record names
that run as `applied.startRunId`. Until a run is applied again, `task review
--verdict accepted` refuses with `APPLY_REQUIRED`: the project still holds the
revised candidate.

Applying a dependent that rewrites a candidate file of an accepted prerequisite
(direct or transitive) keeps the prerequisite accepted and records the extension
under its `review.extendedBy`; the acceptance digest, and so the dependent's
approval, is unchanged. The prerequisite then matches the bytes it was accepted
with or what the last such apply left; any other edit stales it. Applying a task
that does not depend on an accepted task whose files it rewrites stales that task,
reported under `staled` with a stderr warning: re-run its checks, accept it again,
then re-approve every task that depends on it.

Use `revision` for a bounded repair or `blocked` for missing authority/context.
The next revision packet includes the recorded review evidence as feedback;
do not modify it silently after recording the decision.
Evidence is caller-supplied; the controller does not claim to have run its
commands. Acceptance is bound to the brief, dependencies, review evidence and
allowed file contents. Later changes can invalidate it.

Replay and revision check mounts come from the live canonical project root
rather than the frozen candidate snapshot. `runtime.json.runChecks` records
their content identity and the explicit baseline comparison; a revision uses
its immediate parent run, and older artifacts without an identity compare as
`unknown`.

Declare fixed task checks in a reviewed JSON file under `.tinysdd/tasks/` and
pass it to `task add` with `--checks PATH`. The controller validates and binds
the declaration into approval and the packet. The file has `schemaVersion: 1`,
`dependencyMounts` (at most 8) and 1–16 `checks`, each with an `id`, an `argv`
array (never a shell string) whose first item is `node` or a project-relative
executable inside a declared dependency mount, an optional `timeoutMs`
(1000–600000, default 120000), optional `criteria` (`C<n>` ids) and optional
`covers` (`["typecheck"]` declares that a wrapper check runs a typecheck). When the
host runner is available, a checks-bearing packet exposes `run_checks` with optional `checkId` (omitted
means all checks in order). It uses the separate host sandbox runner
(bubblewrap on Linux, Seatbelt on macOS), without network or credentials.
An unavailable host records the reason and
keeps the no-check tool surface. `worker start` and `worker run` repeat the
same `run_checks unavailable: ...` warning on stderr; `--json` keeps stdout to
one JSON result. Dependency mounts cannot overlap allowed
paths. Symlinks inside a mount may point anywhere inside the project (npm
workspace links). A mount that cannot be fingerprinted (a symlink leaving the
project, more than 250,000 entries or 512 MiB) starts the worker without
`run_checks`, with the reason `dependency mount identity unavailable: ...`.

A declared dependency mount that is not a directory in the project (for example
`node_modules` when the dependencies were never installed) makes `worker start`
and `worker run` refuse before anything is written or any model is called, but
only when `run_checks` can be used on this host; on an unavailable host the
worker runs without the tool, as above. The refusal uses
`DEPENDENCY_MOUNT_MISSING` ("The project's dependencies are not installed: the
folder node_modules is missing. Install them in the project, for example with
npm ci, then start again."). `change register` registers the task anyway and adds
a `DEPENDENCY_MOUNT_MISSING` entry to `warnings`.

`limits.maxCheckRuns` defaults to 12 (integer 1–20), charged per individual
check, so size it for the number of declared checks: a slice declaring `test`,
`lint` and `typecheck` spends 3 runs per all-checks call. Budget exhaustion, unknown ids and runner unavailability throw tool
errors and do not end the worker. Pi 1.5.2 makes a batch containing `run_checks`
sequential in assistant source order: `[write, run_checks]` sees the write;
`[run_checks, write]` sees the earlier candidate. No sibling reordering occurs.
OpenCode 2.1.4 has no such order: both calls of `[write, run_checks]` or
`[run_checks, write]` start concurrently, and the check waits until the
message's writes are done, so it usually sees both.
Keep extension discovery and built-ins disabled (`--no-extensions`, `--no-mcp`),
loading only the read-only check client with `read,write,edit,run_checks`. Do not enable codemode, MCP,
tool-search or llama.cpp built-ins. Check time
counts toward the worker deadline; checks are cancelled when the worker ends.
A worker whose Pi tool loadout (announced before the first turn) lacks a
contract tool such as `run_checks` is stopped and fails with `Pi did not declare
run_checks to the model; ...`; `observed.toolLoadout` lists `expected`,
`announced` and `missing`. Do not treat such a run's unrun checks as a model
choice.

Inspect `checks.jsonl`, bounded check-output artifacts and
`result.workerObservedChecks`. The observations identify the checked input
digests and are labeled `acceptanceEvidence: false`. They are worker feedback;
independent operator verification remains required. A checks file may declare
several named checks (e.g. `test`, `lint`, `typecheck`), each with its own argv
and timeout; the worker prompt lists every declared check by id and each
result is reported by id. For a TypeScript/Vue/Svelte slice, one of those
checks must run a typecheck (`tsc --noEmit` or the repository equivalent):
test runners such as Vitest and tsx strip types, so a green test run does not
prove the slice compiles. A wrapper script that runs `tsc` is not inspected;
mark that check with `"covers": ["typecheck"]`. `change validate` warns when a slice writes typed
files and no declared check runs a typecheck; `task add`, `task update` and
`task approve` warn for the same condition on a task's allowed files (only
when a checks file is declared). When the client is
available, the worker contract makes the named host tool explicit and directs
an edit → `run_checks` → fix loop after each eligible ordinary file write or edit.
Failures are fixed only within the approved task boundaries; the worker stops and reports when the
declared budget or required information or permission is exhausted, and names
observed checks separately from checks still unrun. An unavailable client keeps
the existing no-check prompt and Pi tool arguments.

For retained #81 test-review measurements, use `tinysdd --json slice-tests report`
with optional `--feature NAME`. Keep the reported denominators and `UNKNOWN`s:
unreviewed negatives are not false-rejection labels, replay latency is not live
inference, and whole-slice reviews do not label every individual criterion.
Reporting does not invoke a provider or grant acceptance; the active review and
revision flow is described next.

For active review, configure explicit `testReview` positive/negative boundaries,
revision limit, `uncertainRoute: "escalation"` and an unavailable route. Follow
`slice-tests assess` → `slice-tests check` → `slice-tests review`, identifying
implementer, assessor and independent strong reviewer separately. Every positive
requires passing independent checks and a strong-review attestation for the exact
retained input digest. The review command records an external review; it does not
invoke the strong model. Negative assessments feed bounded `worker run --base-run`
revisions. Explicit revision after apply uses the applied project as its base.
Pending/incomplete attempts cannot reset the budget. Use `slice-tests status` to
inspect the retained route. No automatic task/feature acceptance follows.
Operator revision publication follows the controller transition and retains a
retryable intent until its ledger event and immutable record are both present;
repeat the same revision review after a publication failure. An intent from an
uncommitted controller transition remains inert.

`task apply` and `task review --verdict accepted` enforce fresh test review when
an active `testReview` policy with `negativeThreshold` is configured; `feature
accept` additionally runs the configured protected integration tests through real
entrypoints. Old projects without this active policy retain their existing
approval contract. Review, policy and code changes
invalidate the new review binding. `slice-tests dataset --partition test` exports
reviewed #32 cases with immutable evidence and feature/lineage grouping; choose
train/validation/test explicitly. Synthetic inputs stay labeled, unavailable
measurements stay UNKNOWN, and no savings or quality improvement is established
by the offline suite. See the quickstart's active review sequence for arguments.

