# Frontier artifact templates

These files are valid-shaped starting points, not approvals. Replace every
example path, ID and requirement with values from the current repository, then
run the existing validator against the filled change directory. A template
cannot establish a product decision or make a phase current.

Use one change directory:

~~~text
specs/<area>.md
changes/<change-id>/
  change.json
  proposal.md
  design.md
  feature-checks.json
  deltas/<area>.json
  slices/<slice-id>/
    slice.json
    brief.md
    context.json
    checks.json
~~~

When the operator adopts a project constitution, keep the approved files at
the project's chosen ordinary paths and add this optional field to
`change.json`:

~~~json
"constitution": {
  "path": "specs/constitution.md",
  "approval": "specs/constitution.approval.json"
}
~~~

Copy the concise files from
`skills/tinysdd/assets/constitution/templates/` before recording the exact
approval digest. Every slice context must cite all approved constitution lines;
the validator includes both files in preparation and protection. Leave the
field absent when the change does not adopt a constitution.

Copy the templates into that layout:

- proposal.md records behavior, rejection and preservation cases, decisions and
  UNKNOWN facts.
- design.md records interfaces, real callers, wiring responsibilities,
  integration checks and the slice DAG.
- change.json, delta.json, feature-checks.json and slice.json use the exact #20
  JSON keys. Do not add a parallel key for a phase, approval or test role.
- context.json uses the current context compiler manifest. Keep each resource's
  line range exact and explain its purpose.
- checks.json and feature-checks.json use the existing checks-manifest schema.
  Commands are argv arrays, never shell strings.
- feature-integration.json is a fragment, not a whole config. Put its object under
  the `featureIntegration` key of `.tinysdd/config.json`, next to the workers.
- slice-brief.md must contain the exact Slice test review contract and Approved
  slice requirements sections before export readiness.

The example values intentionally point at a hypothetical feature. They are
placeholders until the paths exist in the target repository. For a complete
filled and runnable reference, use examples/artifact-format/ from the TinySDD
checkout. Point the target root at that checkout for this reference example
(the fixture lives only there); the `tinysdd` command comes from the installed
CLI, so no checkout path is needed to run it:

    TARGET_PROJECT=/absolute/path/to/tiny-sdd-checkout
    CHANGE_RELATIVE=examples/artifact-format/changes/broker-recut/change.json
    tinysdd --project "$TARGET_PROJECT" change validate \
      --change "$CHANGE_RELATIVE" \
      --ready --json

The validator is read-only. It reports advisory implementation and slice-test
budget warnings separately from readiness errors. For a real target project, set
`TARGET_PROJECT` to its canonical root; keep `CHANGE_RELATIVE` project-relative.
The `tinysdd` command comes from the installed CLI and always matches the
installed version. Materialize
exact brief, context and checks bytes at the target `registrationPlan` paths,
pass every plan allow/protect/preparation/dependsOn value to task add, and
obtain normal operator approval before exporting a slice.
