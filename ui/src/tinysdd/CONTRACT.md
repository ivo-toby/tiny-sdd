# The contract between the daemon and the CLI

The daemon runs `node bin/tinysdd.mjs --json --project PATH ...` and reads the answer with the parsers in this folder.
The core is untyped `.mjs`, so this list and the tests below are the contract. Change the core and this file together.

- Every answer is one JSON envelope: `{ ok: true, data }` or `{ ok: false, error: { code, message, details? }, data? }`, exit code 0 or 1.
  Read by `readEnvelope` in `client.ts`. A success without `data`, or with exit code other than 0, is `TINYSDD_INVALID_OUTPUT`.
- `data.schemaVersion` (or `phaseSchemaVersion` for `phase status`, `report.schemaVersion` for the two reports) must be exactly `1`, else `TINYSDD_SCHEMA_UNSUPPORTED`.
- Flags go as `--flag=value`, so a value that starts with `-` is never taken for a flag. Exceptions: `worker events` (`--run X --after N --limit N`) and `init` (`--worker X --provider X ...`) pass their values as separate words.
- Types: `s` string, `n` number, `b` boolean, `[]` array, `?` may be absent or null, `|null` null on purpose.

Tests: `contract-change.test.ts`, `contract-flow.test.ts`, `contract-read.test.ts`, `contract-worker.test.ts`, `contract-locked.test.ts`
(real CLI through the client), `contract-fixtures.test.ts` (fixtures), and in the core `tests/ui-contract.test.mjs`
(the same fields, asserted on the CLI from the core's own suite; its table at the top is this file as data).

## Commands

### Change documents (`change-client.ts`, `parse-change.ts`)

| Command | Fields the daemon reads (under `data`) | Test |
| --- | --- | --- |
| `change --help` | `help` s: one line `  name  text` per subcommand; `new list status approve skip register` must all be there | contract-change |
| `change list` | `schemaVersion`; `changes[]`: `id` s, `title?` s, `valid` b, then if valid `stage` s, `next` s, `accepted` b, `documents.{brief,design,slices}.{state s, digest? s}`; if not valid `error.{code,message}` | contract-change |
| `change status --id=ID` | `schemaVersion`; `id`, `title?`, `stage`, `next` s; `documents.<doc>.{doc, state, digest?, files[].{path s, bytes n, sha256 s}, approval?.{by,at,digest}, skip?.{by,at,reason}, approvable?: {ok b} or {ok:false, code, message}}`; `registration.{expected[], registered[], complete b}`; `acceptance?.{by,at}`. `state` is one of `missing draft approved stale skipped` | contract-change, contract-flow |
| `change new --id=ID --title=T` | `id`, `title`, `stage` s | contract-change |
| `change approve --id --doc --by --digest` | success only (data is not read) | contract-change |
| `change skip --id --doc=design --by --reason` | success only | contract-change |
| `change register --id=ID` | `registered[]`, `alreadyRegistered[]` s; `warnings[]` of `{message s}` (also `code`, `taskId`, see below); `stage` s | contract-change, contract-flow |

### Tasks and reports (`client.ts`, `parse-task.ts`, `parse-report.ts`)

| Command | Fields the daemon reads (under `data`) | Test |
| --- | --- | --- |
| `status [--feature=F]` | `schemaVersion`; `feature?`; `tasks[]`: `id brief status` s, `feature?` s, `order` n, `dependsOn[] dependents[] blockedBy[] allow[]` s, `protect?[]`, `worker? workerReason?` s, `approval?.{by,reason,approvedAt s, current b}`, `review?.{verdict,by,reviewedAt s, current? b, appliedFromRun?.{runId, identical?}}`, `applied?.{runId,appliedAt s, files n}`, `closure?.{kind,by,reason,closedAt s, supersededBy?[]}`, `verifications?[]` (as `task verify`, plus `current b`, `staleReasons?[]`) | contract-read, contract-flow, contract-worker |
| `next` | as `status`, plus `next`: null or `{action s, taskId s}` | contract-read, contract-flow |
| `phase status --feature=F` | `phaseSchemaVersion`; `feature` s; `phases.<name>.{configured b, status s, staleReasons?[]}` | contract-read |
| `usage report --feature=F` and `feature report --feature=F` (same parser) | `feature` s; `accepted stale eligible` b; `report.{schemaVersion, generatedAt s}`; `report.frontier.totals` and `report.local.totals`: `input output reasoning cacheRead cacheWrite totalTokens` (n or `"UNKNOWN"`), `knownSubtotals` (n or null per key), `missing[]` s | contract-read |
| `usage record --feature --phase --model --input --output --cache-read --cache-write --total [--reasoning]` | success only | contract-read |
| `task approve --id --by --reason` | success only (`data` is an object); `status` then shows `approval.current` | contract-worker, contract-locked |
| `task apply --id --run --by` | success only | contract-worker |
| `task verify --id --run` | `verification.{verificationId s, runId s, status` `passed`/`failed`, `verifiedAt` or `finishedAt s, current b, staleReasons?[], checks[].{id,outcome s, exitCode? n, timedOut? b, durationMs n, truncated? b, tail? s}}` | contract-worker (needs the host check runner; skipped without it) |
| `task review --id --verdict --evidence --by` | success only | contract-worker |
| `feature accept --feature --by --reason` | success only | refusals only (gap, below) |

### Workers and setup (`worker-client.ts`, `parse-worker.ts`, `parse-launch.ts`, `parse-config.ts`, `parse-setup.ts`, `parse-events.ts`)

| Command | Fields the daemon reads (under `data`) | Test |
| --- | --- | --- |
| `init [--worker --provider --model --profile]` | `configCreated` b; `profile?.id` s | contract-read |
| `config show` | `config.defaultWorker?` s; `config.workers.<name>.{type provider model s, opencodeConfig? profile? s, limits.{timeoutMs,maxToolCalls} n}`; `provenance.workers.<name>.{source` `config.json`/`config.local.json`, `limitSources.{timeoutMs,maxToolCalls}` `worker`/`profile`/`default`}` | contract-read, contract-worker |
| `config show --worker=NAME` | `profile?.{id s, status? s}` | contract-worker |
| `config validate` | success (the project check; the CLI's code and message are shown) | contract-read |
| `models` | `profiles[].{id s, route? s, status? s, contextWindow? n, headline?.pass1? n, conflict? b}`; `warnings[]` s | contract-read, contract-fixtures |
| `models --route=ID` | the same list, narrowed to that model | contract-worker |
| `worker --help` | `help` s, one line `  name  text` per subcommand (`start status stop events set remove default`) | contract-worker |
| `worker set --help` | `help` s, one line `  --flag ...` per flag (`--worker --type --opencode-config --provider --model --profile --timeout-ms --max-tool-calls`) | contract-worker |
| `worker set --worker [--type --opencode-config --provider --model --profile --timeout-ms --max-tool-calls]` | `worker` s, `created changed` b, `profile.{selectedBy s, id? s, status? s, measured? b, previous? s}`, `warnings?[]` | contract-worker |
| `worker remove --worker`, `worker default --worker` | `worker` s | contract-worker |
| `worker start --task [--worker --base-run]` | `id` s (the launch), `warnings?[]`, `preflight.warnings?[]` | refusals only (gap) |
| `worker status --id=LAUNCH` | `status` one of `starting running stopping finished interrupted`; `stopRequestedAt?` s; `request.{id taskId worker requestedAt s, pid? n}`; `result?.{ok, data?.{runId? outcome?}, error?.{code,message}}` | contract-worker |
| `worker stop --id --wait-ms` | success only | contract-worker |
| `worker events --run --after [--limit]` | `runId runner` s; `events[].{index n, kind s, ...per kind}`; `nextCursor` n; `hasMore complete` b; `outcome?` s | contract-worker |

## Error codes the daemon or the page treats specially

| Code | Where it matters | Test |
| --- | --- | --- |
| `LOCKED` | `client.ts` retries it with a growing delay; any other code is returned at once | contract-locked |
| `VERIFY_CHECKS_FAILED` | `task verify` prints it beside a full `data.verification`: the daemon reads that as a failed result, not an error | contract-worker (check runner) |
| `RUN_NOT_FOUND`, `RUN_OUTPUT_MISSING` | `worker events`: become codes of the daemon's own, the run page says the run is gone or has no output | contract-worker |
| `CHANGE_NOT_FOUND` | `prepare.ts`: becomes `FEATURE_NOT_FOUND` | contract-change |
| `CHANGE_EXISTS` | `interview-create.ts`: the next free id is tried | contract-change |
| `CHANGE_DIGEST_MISMATCH` | page: "the document changed after you opened it" | contract-change |
| `CHANGE_PREVIOUS_NOT_APPROVED`, `CHANGE_DOC_NOT_APPROVED`, `CHANGE_DOC_STALE` | in `approvable.code` of `change status` and as refusals of `change approve` and `change register`; `views.ts` and `document-reasons.ts` treat them as obvious reasons, `loop-support.ts` ignores the first | contract-change |
| `DEPENDENCY_MOUNT_MISSING` | a `code` of a `change register` warning (`{code, taskId, message}`; the parser keeps the message only), and the `error.code` a launch result carries when `worker start` finds a declared mount missing; `stage-model.ts` shows its message | register warning: contract-flow. Launch result: gap |
| `LAUNCH_NOT_FOUND` | `worker status`, `worker stop` | contract-worker |
| `WORKER_IS_DEFAULT`, `WORKER_NOT_SELECTED`, `WORKER_PREFLIGHT_FAILED` | shown verbatim in the workers settings and the start button | contract-worker |
| `FEATURE_NOT_ACCEPTED`, `FEATURE_INTEGRATION_CONFIG` | `feature accept` refusals, shown verbatim | contract-worker |
| any other `error.code` | passed to the page as `error.cli.{code,message}` and shown | stub tests |

## Gaps (named, not faked)

- `worker start` succeeding, and a worker run that ends with `completed`, `tool_limit` or a `DEPENDENCY_MOUNT_MISSING` launch error:
  the test runtime of the core (`TINYSDD_WORKER_TEST=1`, `runtime: { test: true }`) is reachable in-process only, not through the CLI, and a real run needs Pi and a model.
  Covered instead: its refusals, `worker status`, `worker stop` and `worker events` on folders written the way a launcher and a worker write them.
  `handmade-worker-start.json` stays handmade; `contract-fixtures.test.ts` checks the keys it shares with a real `worker status`.
- `feature accept` succeeding needs a configured integration check and its sandbox run: only its refusals are covered.
  `handmade-next-accepted.json` and `handmade-usage-report-accepted.json` stay handmade and are checked key by key against real output.
- `task verify` needs the host check runner (bubblewrap). The tests skip, with a message, where it is missing; the recorded `verify-*.json` fixtures stay as committed.
- `handmade-models.json` (it holds a profile in conflict and one without a route, which a real registry may not have) and the two `*-old.json` help fixtures (an older CLI) stay handmade by design.

## Fixtures

`npm run build && npm run record-fixtures` (in `ui/`) records `change-help`, `change-list-empty`, `worker-help-new`, `worker-set-help-new`,
`worker-status-finished`, `worker-stop`, `task-approve`, `verify-passed` and `verify-failed` from the real CLI, with ids, times, durations,
pids and absolute paths normalised. `contract-fixtures.test.ts` records them again and compares with the committed files.
