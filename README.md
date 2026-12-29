# TinySDD

Spec-driven development for small implementation models, with quality as the
primary goal. A strong coding agent prepares specifications, context and
acceptance tests; a smaller model implements bounded tasks; you review and
accept the result.

TinySDD provides a Node.js CLI, coding-agent skills and retained execution
records. The CLI manages setup, tasks, sandboxed workers, checks and evidence.
The outer coding agent handles requirements, design and review. There is no
WDD dependency and no automatic feature acceptance.

[Get started](#installation-and-first-use) · [Workflow](#building-a-feature) ·
[Benchmark results](#benchmark-results) · [CLI reference](#cli-reference) ·
[Limitations](#current-state)

## Benchmark results

TinySDD measures small models on the [Aider polyglot benchmark](docs/polyglot-benchmark-results-2026-10-28.md):
207 oracle-checked Exercism exercises in six languages, one attempt plus one revision with the test output, tests in an offline container. pass@1 is the first attempt. pass@2 includes the revision. Each score belongs to the exact configuration in its registry profile, and noise is about ±3 points per run.

![pass@1 and pass@2 per model on the Aider polyglot benchmark](docs/assets/polyglot-scores.svg)

![Minutes per task per model](docs/assets/polyglot-time.svg)

![pass@1 against minutes per task: top left is fast and good](docs/assets/polyglot-tradeoff.svg)

| Model | Quant | Hardware, backend | Bench key: settings | pass@1 | pass@2 | min/task |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Qwen3.8-Next-Flash | unknown | randal (MI50), llama.cpp | `qwen38nextflash` | 86.5% | 97.1% | 2.0 |
| Muse Glimmer 1.5 | INT4-Q4_K | Titan RTX, llama.cpp with dflash2 draft | `glimmer15`: 20 min timeout, Pi 1.5.2 | 86.0% | 97.6% | 0.9 |
| Muse Glimmer | Q4_K_M | Titan RTX, llama.cpp | `muselim`: 20 min timeout | 84.5% | 93.7% | 7.9 |
| Inkling 2 Mini | SQ20 | Titan RTX, Strata | `inkling2sq20`: Pi 1.5.2 | 82.6% | 95.2% | 2.4 |
| Qwen4-35B-A3B | unknown | Titan RTX, llama.cpp | `qwen4xh`: reasoning effort xhigh, Pi 1.5.2 | 80.7% | 93.2% | 3.2 |
| Caveling-2-Mini | NVFP4 | Titan RTX, llama.cpp with DSpark draft | `caveling`: Pi 1.5.2 | 79.2% | 96.1% | 1.4 |
| Gemma 4 26B-A4B | Q4_K_M | Titan RTX, llama.cpp | `gemma26lim`: 32k output tokens, 20 min timeout | 78.3% | 94.2% | 9.0 |
| Qwen4-35B-A3B | unknown | Titan RTX, llama.cpp | `qwen4`: thinking high, Pi 1.5.2 | 71.5% | 88.4% | 1.3 |
| Qwen3.8-Pi | Q4_K_M | Titan RTX, llama.cpp | `qwen38pi` | 70.0% | 86.5% | 1.6 |
| Qwen3.6-35B-A3B | Q3_K_M | Titan RTX, llama.cpp | `qwen36mt32`: 32k output tokens | 66.7% | 87.0% | 2.7 |
| North Mini Code | Q4_K_M | Titan RTX, llama.cpp | `north` | 52.7% | 74.9% | 9.3 |

What the measurements show:
- Generic instruction candidates did not help. Seven candidates on five models were confirmed on held-out exercises, and none was kept.
- Looser limits helped more. Higher token limits and longer timeouts raised pass@1 by 2.5 to 4.8 points on every model tried.
- The revision round is the strongest mechanism. It adds 9 to 22 points from pass@1 to pass@2.
- Muse Glimmer 1.5 is the best Titan model: 86.0% pass@1 and 97.6% pass@2 at 0.9 min per task, level with qwen38nextflash on randal and 1.5 points above its predecessor muselim at a ninth of the time. Qwen4 at reasoning effort xhigh gains 9 points of pass@1 over high, at 2.5 times the time per task.
- A fast worker with escalation to a strong worker solves more than the strong worker alone in about half the time (simulated, issue #164).

The full table, the method, the caveats and the cost are in the [results report](docs/polyglot-benchmark-results-2026-10-28.md). Exercism exercises are public and probably in the training data, so absolute scores are inflated and the ranking carries more information than the numbers. The inkling2sq20, qwen4, qwen4xh, caveling and glimmer15 runs used a newer Pi version than the other rows, so they are not paired with them; qwen4 also ran with thinking high, because its chat template has no medium level, and qwen4xh with reasoning effort xhigh, which TinySDD profiles cannot select yet. The benchmark code is in `bench/polyglot` and is not shipped in the npm package.

## Current state

The CLI is [published on npm](https://www.npmjs.com/package/tinysdd).
This README describes the current `main` branch. Check `tinysdd --version` and the
[published releases](https://github.com/ivo-toby/tiny-sdd/releases) when using an
older installation.

TinySDD is usable for supervised trials. It remains experimental: passing tests
or a small model pilot does not establish reliable delivery across projects.

| Area | Available now | Remaining limits |
| --- | --- | --- |
| Onboarding | Global CLI, prerequisite checks, Linux sandbox startup probe, explicit Pi model discovery, version-matched Claude/Codex skill installation | Setup does not install prerequisites, authenticate models or run inference. |
| SDD preparation | Constitution entry check; specify, research, plan and slice skills; portable change artifacts and cited context | The skills guide the outer agent. They are not an automatic end-to-end planner. |
| Workers | Pi or OpenCode execution in disposable sandboxed copies; protected inputs; per-task worker choice; retained candidates, patches, checks and usage | Pi is pinned to **1.5.2**, OpenCode to **2.1.4**. Pi and OpenCode workers get `run_checks` on Linux (bubblewrap) and macOS (Seatbelt); the macOS check runner refuses root, and live macOS and OpenCode check runs are unverified. `worker stop` is Linux-only. |
| Review and acceptance | Explicit task approval, candidate application, review and feature integration checks; living-spec archive tooling | The operator owns decisions. `feature accept` requires a configured integration command and fresh evidence. |
| Slice-test assessment | Configured Jev assessment, bounded revisions, independent checks and a recorded strong review | Strong-model review is externally performed and attested. Live comparative evaluation remains open. |
| Benchmarks | Retained runs, independent visible/held-out verification, qualification and effective-settings confirmation | Coverage and fixture quality still need calibration. A benchmark score is not a guarantee of correct code. |
| Operator page | `ui/tiny-sdd-ui`: a daemon and web page with project list, adding, creating and initialising a project, overview with "Your turn", task view and a live run view; access key, bind address and allowed hosts for VPN use | It can approve, start and stop a worker, apply, review and accept on a logged-in operator's request, each as the CLI command shown next to the button and only when the CLI agrees; it does nothing on its own unless you switch on its opt-in adversarial review loop (a strong model reviews finished runs and sends findings back to the worker; it never accepts by itself on this CLI). A worker it starts inherits the daemon's environment. Built from a checkout, not on npm. Tried only in Chromium and on Linux, and not against a live Pi or OpenCode worker. See [ui/README.md](ui/README.md). |
| Model registry | Profiles in `profiles/` per exact model configuration (route, context, `maxTokens`, timeout, thinking) with aggregate polyglot benchmark results; `setup` installs the registry, `init --model` selects the matching profile, `tinysdd models` lists them, `tinysdd profiles new` creates a local one and `tinysdd profiles update` refreshes the registry. The developer benchmark in `bench/polyglot` is not shipped in the npm package. | Worker runs apply the profile's context window, `maxTokens` and limits; the server must actually serve that configuration. A registry score describes that exact configuration, not the model in general. |

Other open work includes [full workflow experiments](https://github.com/ivo-toby/tiny-sdd/issues/110),
[benchmark score calibration](https://github.com/ivo-toby/tiny-sdd/issues/33) and the
[open bug reports](https://github.com/ivo-toby/tiny-sdd/issues?q=is%3Aissue+is%3Aopen+label%3Abug).
The dated experiment reports are historical evidence, not a current model ranking.

## Installation and first use

Prerequisites:

- **Node.js >= 22.19.0**.
- **Pi 1.5.2** (`@earendil-works/pi-coding-agent`, exact pin; 1.0.0 and 1.4.0 are refused), installed beside the Node
  executable used by TinySDD, with an explicit provider/model in Pi's `models.json`.
- Or, for an OpenCode worker: **OpenCode 2.1.4** (exact pin), a single binary at
  `~/.opencode/bin/opencode`, and an OpenCode config file that defines the provider.
  See [OpenCode workers](#opencode-workers).
- **Linux:** bubblewrap and util-linux (`prlimit`, `setpriv` for the check
  runner), with working user namespaces. In an LXC/Incus container,
  host/container policy can prevent sandbox startup even when bubblewrap is
  installed.
- **macOS:** `/usr/bin/sandbox-exec` (Seatbelt) for worker isolation and the
  check runner. `worker stop` requires Linux `/proc` and is refused on macOS.

```sh
npm install --global tinysdd
tinysdd --version
tinysdd setup
```

Setup checks the prerequisites, downloads the matching release's skills and
documentation, installs them under `~/.agents/tinysdd`, and registers `tinysdd`
and `tinysdd-setup` in `~/.agents/skills` and `~/.claude/skills`. It also
installs the model-profile registry under `~/.config/tiny-sdd/registry`
(`$XDG_CONFIG_HOME` and `$TINYSDD_CONFIG_DIR` are honored). It runs globally: do
not pass `--project`. Existing conflicting files are reported rather than
overwritten, and missing prerequisites are reported with instructions, not
installed. See the [setup guide](docs/setup.md) for exact prerequisite
installation, Pi model configuration and container troubleshooting.

Then open a **fresh coding-agent session in your target project**:

| Agent | First project setup | Feature work |
| --- | --- | --- |
| Claude Code | `/tinysdd-setup` | `/tinysdd` |
| Codex | `$tinysdd-setup` | `$tinysdd` |

The setup skill guides project initialization, worker selection, effective model
settings and an authorized first worker trial. The product skill checks the
constitution before choosing a change: create/adopt one, repair a stale one, or
explicitly skip optional adoption. An existing change's constitution reference
cannot be bypassed by skipping.

If you prefer manual initialization, replace the provider/model placeholders
with exact IDs from your Pi configuration:

```sh
cd /path/to/your-project
tinysdd init --worker local --provider PROVIDER_ID --model MODEL_ID
tinysdd config validate --worker local
tinysdd worker settings --worker local --entry-kind real
```

`init` writes `.tinysdd/config.json` and a `.tinysdd/.gitignore` that keeps
`runs/`, `launches/` and `config.local.json` out of version control. With
`--model` it selects the registry profile measured on that exact route; pass
`--profile ID|PATH` when several match, and see `tinysdd models --route MODEL_ID`.
Initialization does not configure Pi or prove that inference works. Read the
settings report before running a model. A requested thinking level may not be
transmitted by Pi or honored by the server.

### Upgrading

```sh
npm install --global tinysdd@latest
tinysdd --version
tinysdd skills update
tinysdd profiles update
```

`skills update` replaces `~/.agents/tinysdd` with the new version's skills and
docs and restores missing skill links; `profiles update` replaces the installed
registry. Local profiles in `~/.config/tiny-sdd/profiles/` and project
configuration are left alone. Running only `setup` after an upgrade reports a
conflict, because the installed files differ from the new release; after both
updates it succeeds and rechecks the prerequisites. Start a fresh agent session
afterwards so it loads the updated skills. See
[the setup guide](docs/setup.md#upgrading).

## Building a feature

1. **Specify:** agree on observable behavior, constraints and acceptance criteria
   with the strong agent.
2. **Research and plan:** inspect the existing code and callers, retain cited
   context, and design the change and its integration points.
3. **Slice:** create coherent tasks with dependencies, expected files, protected
   feature tests and declared checks. File budgets are advisory, not a universal
   two-file limit.
4. **Approve and implement:** approve each task's current inputs and run a named
   worker. The worker writes implementation code and its own slice tests in a
   disposable copy. It can create or modify additional ordinary files, but cannot
   alter protected tests or preparation inputs.
5. **Verify and review:** independently inspect the candidate and execute checks.
   If the optional slice-test review policy is active, complete its assessment,
   independent checks and strong-review requirements as well.
6. **Apply and accept:** explicitly apply the reviewed candidate, record task
   acceptance, then accept the feature after its configured integration checks.
   Archive accepted changes into living specs through the separate archive tool.

Worker-visible checks are feedback, not final acceptance evidence. A successful
slice is not proof that a feature is wired into the application; integration
tests must exercise real entrypoints.

See the [quickstart](docs/quickstart.md),
[CLI workflow reference](skills/tinysdd/references/cli-workflow.md) and
[artifact format](docs/artifact-format.md) for configuration and file schemas.

## Operator page (tiny-sdd-ui)

`ui/` holds a separate daemon, `tiny-sdd-ui`, that serves a web page for the
projects you register. It is organised around features: a Features board
(a product phase of four steps and a build phase of two), one page per feature
with its step bar, and an Inbox grouped per feature. It shows what waits for you, which task is where, which
worker and model is on it, and the events of a running worker. It reads project
state through the `tinysdd` CLI. Next to each item that waits for you it shows
the command and a button that runs that same command (approve, start or stop a
worker, apply, review, accept a feature) when you press it and confirm; the CLI
still decides and refuses what it would refuse in a terminal. It also starts a
project: it can register a folder, create it with `git init`, and run `tinysdd
init` there, only inside the folders of its `projectRoots` setting. An opt-in review loop (off by default, per project) has a strong model review each finished run, writes its reports to `docs/reviews/` and sends findings back to the worker as a revision; do not combine it with an outer agent that applies and reviews the same tasks. It listens on `127.0.0.1` by default and
needs an access key. It is written in TypeScript with its own dependencies, is
built from a checkout and is not published to npm yet. The `tinysdd` package
stays dependency-free. See [ui/README.md](ui/README.md) for build, commands,
configuration, security and known limits.

## Configuration and defaults

Project configuration lives in `.tinysdd/config.json`; machine-specific overrides
belong in `.tinysdd/config.local.json`. Named workers select a Pi or OpenCode provider/model,
an optional runtime profile, instructions, skills and limits. Keep credentials
in the supported environment references rather than project files.

| Worker setting | Default | Supported range |
| --- | --- | --- |
| `limits.timeoutMs` | `600000` (10 minutes) | 1–3600000 ms |
| `limits.maxToolCalls` | `100` | 1–10000 |
| `limits.maxCheckRuns` | `12` | 1–20 |
| `limits.firstWriteMs` | Disabled | Positive, below `timeoutMs` |

A worker's profile can set these limits as defaults; values in the worker's own
`limits` win. Thinking, output-token limits and context limits come from
Pi/model/profile configuration; the runtime timeout does not set them. Use `worker settings` to
inspect their effective values. Live benchmarks require confirmation of the
current settings digest and any named findings. Ordinary worker runs do not add
that benchmark confirmation step.

### OpenCode workers

For environments that allow OpenCode but not Pi, a worker can use
`type: "opencode"`. TinySDD then builds the whole OpenCode configuration itself.
No project, global, system/MDM or wellknown OpenCode configuration from the host
reaches the worker. Only read and edit tools are allowed; shell, web, subagents
and paths outside the candidate are denied.

```json
"workers": {
  "oc": {
    "type": "opencode",
    "provider": "titan",
    "model": "titan/llamacpp/qwen3.8-pi-q4km-128k",
    "opencodeConfig": "/home/me/.config/opencode/tinysdd-providers.json"
  }
}
```

The named file is read on the host for that one provider and model. The provider
must use `@ai-sdk/openai-compatible` with `options.baseURL`, and `options.apiKey`
must be an `{env:NAME}` reference. A `User-Agent` header is ignored; other
headers are refused. The worker itself only sees the inference relay and a
per-run token. On Linux the OpenCode sandbox gets its own `/proc`, which the
binary needs; Pi workers do not. Declared checks reach OpenCode through a
TinySDD plugin that adds only `run_checks`. OpenCode runs record their own runner identity,
so they never reuse a Pi qualification. See
[the quickstart](docs/quickstart.md#opencode-worker) for details.

Feature acceptance requires `featureIntegration` in the project configuration:
a typed command, protected test paths and the supported host check runner. The
optional `testReview` policy configures slice-test assessment thresholds, revision
limits and escalation behavior explicitly. See the
[configuration examples](docs/quickstart.md#configure-a-worker) and
[active slice-test review flow](docs/quickstart.md#active-slice-test-review).

## CLI reference

Use `tinysdd --help` for the installed version, and `tinysdd COMMAND --help` (or
`tinysdd help COMMAND [SUB]`) for one command's flags and an example. In the
signatures below,
`[ ... ]` means optional, `a|b` means choose one, and uppercase names are
placeholders. Quote values containing spaces. List options accept comma-separated
values; they may also be repeated. Paths stored in task/configuration artifacts
are project-relative unless their schema says otherwise.

### Global options

| Option | Meaning |
| --- | --- |
| `--help`, `-h` | Print help without executing a command. |
| `--version`, `-v` | Print the installed CLI version. |
| `--project PATH` | Select the target project; defaults to the current directory. Not accepted with `setup`, `skills update` or `profiles update`. |
| `--json` | Emit one JSON result on stdout; progress/warnings go to stderr. |

Command options accept both `--name value` and `--name=value`. The global
`--project` option also supports both forms.

### Setup, profiles, configuration and status

```text
tinysdd setup
tinysdd skills update
tinysdd profiles update
tinysdd profiles new --route MODEL [--id ID] [--context-window N] [--parallel N] [--max-tokens N] [--timeout-ms N] [--thinking LEVEL] [--family NAME] [--quantization NAME] [--server NAME]
tinysdd models [--route MODEL]
tinysdd init [--worker NAME --provider ID --model ID [--profile ID|PATH]]
tinysdd config show|validate [--worker NAME] [--profile ID|PATH]
tinysdd status [--feature NAME]
tinysdd next
```

`setup`, `skills update` and `profiles update` are global and refuse
`--project`. `profiles new` writes a configuration-only profile to
`~/.config/tiny-sdd/profiles/` and asks for missing values on a terminal.
Profiles resolve from the project's `.tinysdd/profiles/`, then the user
profiles, the installed registry and the package's bundled profiles; the same id
with different content in two places is an error. `status` shows the
task/dependency state. `next` reports eligible work; it does not dispatch or
approve tasks.

### Change artifacts

```text
tinysdd change validate --change PATH [--ready]
tinysdd change export --change PATH --slice ID --out DIR
tinysdd change new --id ID --title TEXT
tinysdd change list
tinysdd change status --id ID
tinysdd change approve --id ID --doc brief|design|slices --by LABEL --digest SHA
tinysdd change skip --id ID --doc design --by LABEL --reason TEXT
tinysdd change register --id ID
```

`validate` checks a portable change/slice artifact and prints its registration
plan; `--ready` requires it to be ready for registration. `export` writes one
prepared slice bundle. The other commands track a change through brief, design
and slices: an approval binds the exact bytes of the document and any later edit
makes it stale; `register` turns approved slices into tasks. See the
[artifact format](docs/artifact-format.md) and the quickstart.

### Task lifecycle

```text
tinysdd task add --id ID --brief PATH --allow FILE[,FILE] [--context PATH] [--checks PATH] [--protect FILE[,FILE]] [--preparation FILE[,FILE]] [--depends-on ID[,ID]] [--feature NAME] [--worker NAME [--worker-reason TEXT]]
tinysdd task update --id ID --by LABEL --reason TEXT [--brief PATH] [--context PATH] [--checks PATH] [--allow FILE[,FILE]] [--protect FILE[,FILE]] [--preparation FILE[,FILE]] [--depends-on ID[,ID]] [--worker NAME] [--worker-reason TEXT]
tinysdd task approve --id ID --by LABEL --reason TEXT
tinysdd task packet --id ID
tinysdd task apply --id ID --run RUN_ID --by LABEL [--exclude FILE[,FILE]]
tinysdd task verify --id ID --run RUN_ID
tinysdd task review --id ID --verdict accepted|revision|blocked --evidence PATH --by LABEL [--candidate-paths FILE[,FILE]]
tinysdd task close --id ID --by LABEL --reason TEXT
tinysdd task supersede --id ID --with ID[,ID] --by LABEL --reason TEXT
```

- `--allow` records expected output files; it is not an exclusive write allowlist.
  `--protect` binds files that must remain unchanged.
- `--brief`, `--context`, `--checks` and `--preparation` identify the approved
  task inputs. Bound changes require fresh approval.
- `--worker` names the task's preferred worker; `worker run|start` uses it
  unless `--worker` is given there.
- `--by` and `--reason` record attribution and intent; labels do not authenticate
  the operator or grant permission.
- `task verify` runs the task's approved checks against a completed run's
  retained candidate in the host check runner and records the result with the run
  as acceptance evidence produced by the CLI (not by the worker). It exits 1 with
  `VERIFY_CHECKS_FAILED` when a check fails, and it never applies, reviews or
  accepts. `status --json` lists the latest verification per run and whether it
  is still current for the candidate, the checks and the approval.
- Review the isolated candidate before `task apply`. Apply before recording
  `task review --verdict accepted`, which binds the applied project files.
- Closed/superseded tasks leave the active queue. Retirement is refused while
  open tasks depend on them.

### Worker execution and settings

```text
tinysdd worker settings --worker NAME [--profile ID|PATH] --entry-kind real|synthetic [--observed-reasoning-tokens N]
tinysdd worker run --task ID [--worker NAME] [--profile ID|PATH] [--base-run RUN_ID] [--baseline-run RUN_ID] [--escalated-from RUN_ID]
tinysdd worker start --task ID [--worker NAME] [--profile ID|PATH] [--base-run RUN_ID] [--baseline-run RUN_ID] [--escalated-from RUN_ID]
tinysdd worker status --id LAUNCH_ID
tinysdd worker stop --id LAUNCH_ID [--wait-ms N]
tinysdd worker events --run RUN_ID [--after N] [--limit N]
tinysdd worker set --worker NAME [--type pi|opencode] [--provider ID] [--model ID] [--opencode-config PATH] [--profile ID|PATH]
tinysdd worker remove --worker NAME
tinysdd worker default --worker NAME
```

`set`, `remove` and `default` change the workers of an existing project in
`.tinysdd/config.json` (profile selection as in `init`; refused while a launch of
that worker runs; `--type opencode --opencode-config /abs/path` makes an OpenCode worker). Approvals bind a task's worker name, not the worker's model, so
a change keeps them; see `docs/quickstart.md`, "Configure a worker".

`run` waits for completion. `start` detaches the worker from the caller's shell;
use it for long model calls from a coding agent and poll with `status`, which
reports `running`, `stopping`, `finished` (with the result) or `interrupted`.
`--base-run` continues from a retained candidate; `--baseline-run` uses an
immutable baseline for controlled replay. These are distinct operations with
freshness/identity checks, not permission to reuse arbitrary output.
`--escalated-from` records the failed run this one escalates from. When a run
does not complete and `workerTiers` lists a stronger worker, the result suggests
that command; the controller never starts it itself.
`stop` preserves evidence and finalizes a stopped run; it is Linux-only.
`events` reads the normalized events of one run, also while it runs, and changes
nothing. It exits 0 whatever the run's outcome; the outcome is in `data.outcome`.
See the [quickstart](docs/quickstart.md).

### Benchmarks and qualification

```text
tinysdd bench run --worker NAME [--profile ID|PATH] [--suite PATH] [--repeat K] --entry-kind real|synthetic --confirm-settings DIGEST [--ack-finding CODE] [--observed-reasoning-tokens N]
tinysdd bench qualify --results PATH[,PATH] [--suite PATH] [--worker NAME] [--target ROLE=NUMBER,...]
tinysdd bench rescore --record PATH [--target ROLE=NUMBER,...]
tinysdd bench qualification show --record PATH [--suite PATH] [--worker NAME]
```

`--confirm-settings` is the digest you reviewed from `worker settings`.
`--ack-finding` is a list of findings you explicitly acknowledge, such as
`THINKING_CONTROL_MISMATCH`; do not blindly copy acknowledgements.
`qualify` scores retained evidence; `rescore` changes the scoring target without
rerunning inference. Qualification is bound to the recorded configuration, not
just a model name. See [benchmark usage](docs/quickstart.md#run-an-isolated-benchmark).

### Feature acceptance and phase records

```text
tinysdd feature report --feature NAME
tinysdd feature accept --feature NAME --by LABEL --reason TEXT
tinysdd phase record|research [--phase research] --feature NAME --proposal PATH --context PATH --by LABEL --reason TEXT [--predecessor ID] [--worker NAME]
tinysdd phase status --feature NAME [--worker NAME]
tinysdd phase advance --from research --to plan --feature NAME --by LABEL --reason TEXT [--record ID] [--worker NAME]
```

`feature accept` executes the configured integration check before recording
acceptance. The phase CLI currently supports the **human research handler** and
research-to-plan transition only; advancing records entry into planning, not
approval of a design or slice plan.

### Slice-test assessment and strong review

```text
tinysdd slice-tests assess --id ID --run RUN --change PATH --implementer ID --producer ID --provider-config PATH --credential-env NAME
tinysdd slice-tests status --id ID
tinysdd slice-tests check --id ID --event EVENT
tinysdd slice-tests review --id ID --event EVENT --input-digest SHA --reviewer ID --strength strong --attested true --verdict accepted|rejected --evidence PATH
tinysdd slice-tests report [--feature NAME]
tinysdd slice-tests dataset --partition train|validation|test [--feature NAME]
```

`--credential-env` names an environment variable; it does not take a secret value.
`assess` invokes the configured assessment provider. `check` independently runs
the retained candidate's declared checks. `review` records external strong-review
attestation for the exact input digest; it does not invoke a strong model.
Reports and dataset exports do not approve or accept work.

### Strong-model usage accounting

```text
tinysdd usage record --phase PHASE --model MODEL --input N --output N [--reasoning N] [--cache-read N] [--cache-write N] [--total N] [--task ID] [--feature NAME]
tinysdd usage import --file PATH
tinysdd usage report --feature NAME
```

Phases: `specify`, `research`, `plan`, `slice`, `write-tests`, `review`, `rescue`.
Record measured usage only; missing telemetry remains unknown. Worker runs also
retain duration, tool activity, check outcomes and available provider token usage.

## Source-checkout tools

Some workflows remain repository scripts rather than installed `tinysdd`
subcommands. Run them from a clone; `scripts/`, benchmark fixtures and tests are
not shipped in the npm package.

| Script | Purpose |
| --- | --- |
| `node scripts/research.mjs --help` | Prepare bounded research packets and validate selections. |
| `node scripts/harness-adapter.mjs --help` | Begin/finalize retained Claude Code, OpenCode or interactive Pi runs. |
| `node scripts/archive-change.mjs --help` | Archive a freshly accepted change and merge its living specs. |

See the [artifact format](docs/artifact-format.md),
[research packets](docs/research-workflow.md),
[harness adapters](docs/harness-adapters.md) and
[living specs](docs/artifact-format.md#living-spec-merge-drafts-and-archives-30) for their contracts.

## Development and evidence

The CLI uses Node.js ESM with **no runtime dependencies and no build step**.
From a checkout:

```sh
TYPESAFE_API_KEY=stub npm test
node bin/tinysdd.mjs --help
```

Tests use fake runtimes and require no model, Pi, sandbox executable or network.
They establish software behavior, not live-model quality. CI checks the supported
Node versions; [the release workflow](docs/releases.md) versions and publishes
the npm package after its release checks.

A clone also provides repository-local registrations under `.claude/skills` and
`.agents/skills`. Start a fresh agent session in the clone to discover them;
global `setup` is what makes the skills available from other projects.

Historical measurements are retained under `experiments/` and dated result
reports, including the [bounded feature pilot](experiments/003-idempotent-reservations/README.md)
and [early CLI pilot](docs/cli-pilot-results-2026-09-06.md). Their outcomes belong
to those exact fixtures, model configurations and review conditions. Current
benchmark work must retain unsuccessful runs and distinguish fixture failures
from model failures.
