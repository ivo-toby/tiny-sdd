# Agent instructions for tiny-sdd

TinySDD is an operator-led spec-driven development workflow for small (20–30B)
implementation models. A strong model prepares specs, slices and context; a small
model implements one bounded slice in a sandboxed disposable copy; the operator
approves and accepts. Start with `README.md`, `docs/current-scope.md` and
`docs/worker-runtime-next.md`. Work is tracked in GitHub issues (epics #2–#6).
If you are orchestrating (planning the queue, writing implementation notes,
reviewing PRs) rather than implementing one issue, read `docs/orchestration.md`.

## Setup and tests

- Node ≥ 22, ESM (`.mjs`), **no dependencies**. There is nothing to install in the
  repository root. `ui/` is the one exception; see "The `ui/` daemon" below.
- Run the suite with `TYPESAFE_API_KEY=stub npm test`. All tests must pass.
  Without that variable, 5 semantic-gate tests fail because the missing key
  short-circuits before the stubbed judge is called; that is not your bug.
- Run one file with `TYPESAFE_API_KEY=stub node --test tests/<file>.test.mjs`.
- Tests must not need network access, Pi, bubblewrap or a model. Worker tests use
  the fake Pi runtime in `tests/worker.test.mjs` (`runtime: { test: true, ... }`,
  enabled by `TINYSDD_WORKER_TEST=1` in that file's setup); CLI tests exec
  `bin/tinysdd.mjs` as a subprocess.

## Conventions

- **Quotes:** match the file. `src/worker.mjs`, `src/pi-environment.mjs` and
  `tests/worker.test.mjs` use double quotes; `src/controller.mjs`, `bin/`,
  `src/config.mjs`, `src/fs-utils.mjs` and the other tests use single quotes.
- **Errors:**
  - controller and CLI: `tinyError(CODE, message, details)` from
    `src/fs-utils.mjs`, with an UPPER_SNAKE code;
  - worker: `WorkerError`; Pi environment: `PiEnvironmentError`.
- **CLI output:** `--json` prints exactly one JSON object on stdout; progress and
  warnings go to stderr. Human output stays short.
- **Comments:** few, and only to explain why. No new top-level dependencies, no
  build step.
- **Controller state** (`.tinysdd/runs/controller.json`, `schemaVersion: 1`):
  - new fields must be optional, and existing state files must stay valid;
  - existing approvals must stay fresh unless the issue says the change is meant
    to invalidate them;
  - add a backward-compatibility test whenever you touch state, approval or
    packet shapes.
- **Docs:** when behavior changes, update `docs/quickstart.md` and
  `skills/tinysdd/references/cli-workflow.md`. In `docs/worker-runtime-next.md`,
  update only the issue's row in the section 3.7 table unless the issue says
  otherwise.

## The `ui/` daemon

`ui/` is `tiny-sdd-ui`, a separate program with its own `package.json`. Read
`ui/README.md` first. These rules apply only inside `ui/`; everything above still
holds for the root.

- **Language and build:** TypeScript in strict mode, with a build step
  (`npm run build` in `ui/` compiles the daemon to `dist/` and the page to
  `dist/web/`). The root stays `.mjs`, dependency-free and without a build step.
- **Dependencies:** allowed only in `ui/` (today dev dependencies only). Never
  add one to the root `package.json`. `ui/` is `"private": true` and is not in the
  root package's `files`.
- **Gate:** run `npm run gate` in `ui/` (build, typecheck, lint, tests). It must
  pass with zero lint warnings. `npm run test:browser` runs the one Chromium test
  and is not part of the gate; run it when you change the page.
- **Tests:** next to the code as `*.test.ts`, run with `node:test` on the built
  output. Same rules as above: no network, no model, no Pi.
- **Errors:** return `Result<T>` (`ok`, `fail` and the `ErrorCode` union in
  `ui/src/result.ts`) for expected failures. Do not throw across module
  boundaries.
- **Page and CSP:** the page is served with `default-src 'self'`. No inline
  script, no inline style, no `style=` attribute strings. Never put data into
  `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`; build nodes
  with the `el()` helper and set data as text. The page runs in a browser and
  must not use Node globals (lint enforces this).
- **Boundary:** the daemon goes only through the `tinysdd` CLI (`--json`) and
  reads files under `.tinysdd/` it needs to show. It never writes `.tinysdd`
  state itself, so it cannot do anything the CLI refuses. A change that makes it
  write or run a state-changing command needs an explicit issue. The one such
  issues so far are #242 (`mkdir`, `git init` and `tinysdd init` to start a
  project, behind the `projectRoots` check) and #243 (`task approve`, `worker
  start`, `worker stop`, `task apply`, `task review` and `feature accept`, each
  only on a request from a logged-in operator, with no automatic follow-up) and
  #250 (`task verify`: the Verify button, and the review loop after a clean
  review; it records a result and never a verdict) and #264 (`worker set`,
  `worker remove` and `worker default` from the project settings, each only on a
  request from a logged-in operator) and #265 (the Inbox buttons that run two of
  those commands in a row, each on one click and with no other follow-up, and the
  one file the daemon writes for them: a remark under `docs/reviews/<task>/`,
  never under `.tinysdd`).
- **Contract with the CLI:** `ui/src/tinysdd/CONTRACT.md` lists every command the daemon runs, the answer fields
  it reads and the error codes it handles. `ui/src/tinysdd/contract-*.test.ts` run the real CLI against it, and
  `tests/ui-contract.test.mjs` fails in the core's own suite when a CLI change drops or retypes one of those fields.
  Change the CLI answer, the daemon's parser, `CONTRACT.md` and that table together. Fixtures recorded from the CLI
  are re-recorded with `npm run record-fixtures` in `ui/`; the `handmade-*` ones are checked against real output.
- **Version:** `ui/package.json` carries the same version as the root; the release
  step keeps them equal.

## Boundaries (non-negotiable)

- No arbitrary command execution inside the worker's inference sandbox; no
  credentials near code that is executed.
- Worker output is never verification or acceptance evidence. The controller
  records operator decisions; it never accepts on its own.
- No silent model or provider fallback.
- Workers never modify the source project; nothing applies patches unless an
  issue explicitly specifies that command.

## Off-limits unless the issue explicitly says otherwise

- `src/jev.mjs`, `src/semantic-policy.mjs`, `docs/jev-*`, and the semantic-gate
  code in `src/controller.mjs` (`semanticGateDecision` and the gate section at
  the top of `reviewTask`). This is the operator's in-progress work.
- `experiments/` (frozen measurement tools and run records) and dated result
  reports such as `docs/*-results-*.md`.

## Workflow

- One issue per branch: `feat/<issue-number>-<slug>`, based on `main`.
- Issues that touch `src/controller.mjs` or `bin/tinysdd.mjs` are done one at a
  time. Rebase on `main` before opening the PR.
- The PR title ends with `(#N)`. The body has these sections:
  - **Why**;
  - **What**;
  - **Verified:** the exact commands and test counts you ran;
  - **Not verified:** for example live Pi/bubblewrap behavior;
  - `Closes #N`.
- Keep commits small and focused, with messages that explain why.
- Stay inside the issue's scope. If the issue is ambiguous, contradicts the code,
  or needs a product decision (anything that changes what approval, acceptance
  or verification means), stop and ask in the issue or PR instead of choosing.
- Prefer a test that fails without your change (check it by temporarily reverting
  the change) for every behavior you add.

## Evidence

Report only test results you actually ran, with exact counts. Never claim
live-model, Pi or bubblewrap behavior you did not observe; say it is unverified.
