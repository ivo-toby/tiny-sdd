# Task brief: <change name>

Status: draft / approved in conversation / needs revision / ready for user review

## For the operator

Optional. A few plain bullets for the person who approves this task and may not
know the code: the product, not the process. No file paths, internal names or
TinySDD terms. The operator UI shows this section as written; without it the UI
falls back to the first paragraph of "Outcome and boundaries". Delete the
section if you cannot say it simply. Keep the two labels as they are.

What gets built:

- <One plain sentence on what exists or behaves differently afterwards.>

Done when:

- <One plain sentence on how the operator can tell it works.>

## Outcome and boundaries

<The requested observable change. State what is intentionally out of scope and
what behavior or state must remain unchanged, including on rejection.>

## Sources and open decisions

- <Source path and symbol or section>: <fact it establishes>.
- <UNKNOWN or proposed decision>: <question and why it affects this change>.

## Acceptance and checks

| Situation | Expected result and preserved state | Source or approved decision | Exact check |
| --- | --- | --- | --- |
| <success or relevant rejection case> | <observable behavior> | <reference> | <command or inspection> |

<Optional: prefix a row's first cell with a stable `C<n>` id (C1, C2, ...) to
make that row a semantic-gate criterion; the evidence file's `## Checks`
section (`- name: pass|fail` lines) is what the gate judges it against. Rows
without a `C<n>` id, or a table with none, can warn but never block. Delete
this note if none apply.>

<State any test-writing approval needed, verification limitations, or checks
that cannot be run. Delete this note if none apply.>

For a TypeScript/Vue/Svelte change, include a typecheck (e.g. `tsc --noEmit`)
as a check; test runners such as Vitest and tsx strip types, so passing tests
do not prove the change compiles.

## Expected changes and stop conditions

- <Expected path>: <purpose of the change>.
- Stop and ask if <specific missing fact, scope change, or authority boundary>.

## Approval and handoff

Approval: <reference to the actual user instruction, or pending; this field does
not grant approval by itself>.

Evidence: <observed check results and links to retained output when available>.

Remaining work or concerns: <unmet outcomes, unrun checks, and review limitations>.
