# TinySDD web UI handover

## Start here

Continue on [`feat/232-ui-consolidated`](https://github.com/ivo-toby/tiny-sdd/tree/feat/232-ui-consolidated), not on `main` or one of the old UI branches. On `strongbad-ivo` the worktree is `/home/ivo/workspace/tiny-sdd/.worktrees/232-ui-consolidated`. The consolidated code was pushed at `0607a69` and the local branch tracks `origin/feat/232-ui-consolidated`. No PR was open at handover. The goal is to establish a test baseline and scope a first preview built from a checkout, not to finish every milestone of [epic #232](https://github.com/ivo-toby/tiny-sdd/issues/232).

Read [AGENTS.md](../AGENTS.md), the [UI README](../ui/README.md), and the [daemon/CLI contract](../ui/src/tinysdd/CONTRACT.md). The README has useful setup and flow details, but its final "Not yet" section predates some implemented features.

## What was consolidated

| Source | Tip | Included work |
| --- | --- | --- |
| `tiny-sdd-wt-252`, `feat/232-ui-step3` | `b262ab6` | Main UI development line |
| `tiny-sdd-wt-267`, `feat/267-feature-pages` | `b262ab6` | Same tip as `wt-252`; no unique commits |
| `tiny-sdd-wt-277`, `test/277-cli-contract` | `87ae963` | Real CLI contract coverage, merged as `427185b` |
| `main` | `7c54ca6` | Merged into the UI line as `0607a69`, not the other way around |

All four tips are ancestors of the consolidated baseline. No conflicts occurred. The original worktrees were left intact. The original `main` checkout had untracked `.unipi/`, a root `package-lock.json`, generated `ui/dist/`, and UI screenshots. Those are not missing source changes; they were left in place rather than imported or deleted. The consolidated worktree was clean before this document was added.

## What is in the checkout

- A separate TypeScript daemon and browser UI under `ui/`. It registers projects, serves an authenticated page, reads snapshots through the CLI and streams worker events. It binds to localhost by default; see the UI README for VPN configuration.
- [#267](https://github.com/ivo-toby/tiny-sdd/issues/267) makes the Features board and per-feature pages the main workflow. Inbox is a cross-feature view; there are also Work log, Runs, Usage, settings and diff views. Start with `ui/src/api/feature-routes.ts`, `ui/web/src/render/`, and `ui/e2e/feature-pages.test.ts`.
- Beyond the read-only milestone: project setup, interview to brief, document review and inline feedback, explicit approvals, build actions, verification, apply/accept, controller conversations, and an opt-in adversarial code-review loop. Pi and Claude cover controller/product roles; there are worker settings for Pi/OpenCode, MCP, time and tool-call limits. Limits are configurable, but timeout recovery is still incomplete.
- The branch includes the protected-file registration fix (#276), missing dependency-mount guard (#278), and Linux mount-cache fix (#280). A missing mount is different from a missing package inside an otherwise usable project (#283).
- [#277](https://github.com/ivo-toby/tiny-sdd/issues/277) adds real-process contract checks on both sides: `tests/ui-contract.test.mjs` in the core suite and `ui/src/tinysdd/contract-*.test.ts` in the UI suite. Update contract docs, tests and fixtures when changing consumed flags, JSON fields or error codes. Check the code before treating an open GitHub issue as unimplemented; many UI issues remain open because the work has not merged.

The CLI owns project state and enforces approvals. The daemon calls `tinysdd --json`; it must not write a project's `.tinysdd/` directly. Keep the core dependency-free. Do not bypass operator decisions, relax worker sandbox boundaries, or use worker output as verification evidence. Daemon-owned state currently uses files, not the SQLite/WAL design mentioned in the epic. Per-worker parallel slot scheduling has not shipped.

## Verification and reproduction

At `0607a69`, on Linux with Node 24, `npm ci` in `ui/`, build, typecheck and lint completed. The focused core-side CLI contract suite passed **7/7**. The full core suite and full UI test run exceeded the shell time limits, so the complete suites are not confirmed green. Browser E2E did not run because Playwright Chromium was absent. Live-model behavior and a full operator smoke were not verified during consolidation. `git diff --check b262ab6..0607a69` was clean; `git diff --check main...0607a69` reported pre-existing extra blank lines at EOF in 12 UI files.

Run from the consolidated checkout (Node >= 22.19.0), with enough time for the full suites:

```sh
TYPESAFE_API_KEY=stub node --test tests/ui-contract.test.mjs
TYPESAFE_API_KEY=stub npm test
cd ui
npm ci
npm run gate
npx playwright install chromium
npm run test:browser
```

The root needs no dependency install. The stub key is required for the core's semantic-gate tests; it is not a real credential. [CI](../.github/workflows/ci.yml) runs the core and UI gate, not Chromium E2E. For a manual smoke, use a throwaway TinySDD project and isolated `TINY_SDD_UI_CONFIG_DIR` and `TINY_SDD_UI_DATA_DIR`; after operator approval to start the daemon, use `node dist/bin.js start` from `ui/`. `node dist/bin.js status` reports the resolved CLI path and version. Use the same checkout's CLI; check for `tinysddBin` or `TINYSDD_BIN` overrides before debugging protocol differences.

## What to do next

1. **Establish the baseline.** Run the full suites and browser tests. In a disposable project, smoke-test the operator flow from an approved plan through change registration, Start, verify, apply and accept. Include a protected file not cited by a slice (#276) and check what the UI shows when a prerequisite is missing. Record actual commands, test counts and anything not exercised. Do not test by starting a worker or applying changes in the original Postgram project.
2. **Make Start and recovery clear.** [#275](https://github.com/ivo-toby/tiny-sdd/issues/275) and [#279](https://github.com/ivo-toby/tiny-sdd/issues/279): show the effective worker/model before Start, make any override and default behavior clear, and explain what can be done after a timeout. [#283](https://github.com/ivo-toby/tiny-sdd/issues/283): design explicit plan prerequisites and expose unmet ones before Start. Whether dependency changes are an operator action or a reviewed slice is still a design decision. [#284](https://github.com/ivo-toby/tiny-sdd/issues/284): show who can fix a blocker and offer **Check again** after they fix it; don't require another worker run to verify unchanged output. The small deterministic recovery path is a better first target than building a general triage agent.
3. **Reconcile docs and preview scope.** Update the UI README's outdated limits and action/security summary after verification. Review the aggregate diff against `main` and report what's verified versus pending. Track [#282](https://github.com/ivo-toby/tiny-sdd/issues/282) separately as a known Linux check-sandbox resource issue; don't assume #280 fixed it.
4. **Keep publication separate.** The UI package is private. [#241](https://github.com/ivo-toby/tiny-sdd/issues/241) and [release docs](releases.md) cover the separate package, owner/bootstrap and trusted publishing, and same-version build/pack/install checks. Checkout preview does not require npm publishing, Vue migration, parallel scheduling, Git isolation or agent-led triage.

## Postgram references

These IDs are for authorized Postgram clients (`pgm recall <id>`); the document does not depend on access to them.

| Record | ID |
| --- | --- |
| Interrupted-session recovery and pre-consolidation checkpoint | `77d748e9-5045-4628-a87e-3c4ceed6f5e5` |
| Consolidation and test evidence | `071a4f6e-9d18-4d4c-a2a5-6210149dfebf` |
| Push confirmation | `417f5bbd-0a55-48fe-a2c6-9e6718f9b770` |

`pgm where --repo git@github.com:ivo-toby/tiny-sdd.git --expand` reported an interrupted Claude Code session, `1a46e02f-73b5-475c-af0e-3680d859f5a8`, under `tiny-sdd-wt-252/ui`. The original transcript was not found during recovery. Use the consolidated branch for new edits; the old session is only a possible source of history.

Postgram was also the **project used in the earlier UI field test**, not just the memory store. The concrete findings are recorded in [#283](https://github.com/ivo-toby/tiny-sdd/issues/283) and [#284](https://github.com/ivo-toby/tiny-sdd/issues/284): an undeclared `sharp` prerequisite led to repeated runs that workers could not unblock; after the operator installed it, the UI did not offer to recheck the existing run. Manual verify, apply and accept was the way out. Use that case to guide the next regression test, not as evidence that the consolidated branch has been smoke-tested.
