# Slice brief: <slice ID>

Status: draft

## For the operator

Optional. A few plain bullets for the person who approves this slice and may not
know the code: the product, not the process. No file paths, internal names,
requirement IDs or TinySDD terms. The operator UI shows this section as written;
without it the UI falls back to the first paragraph of "Outcome and boundaries".
Delete the section if you cannot say it simply. Keep the two labels as they are.

What gets built:

- <One plain sentence on what exists or behaves differently afterwards.>

Done when:

- <One plain sentence on how the operator can tell it works.>

## Outcome and boundaries

Implement <coherent behavior> for requirements <requirement IDs>. Preserve
<existing behavior>. The worker may create or modify ordinary project files
needed by the implementation; the listed paths are expected outputs for sizing,
not a hard writable ceiling. Deletions, filesystem type changes, protected
feature tests, preparation inputs and task inputs remain out of scope.

## Sources and interfaces

- <interface path:lines>: <contract supplied by the compiled context>.
- <requirement ID>: <approved behavior from the feature delta>.

## Acceptance and checks

| Situation | Expected result and preserved state | Requirement | Exact check |
| --- | --- | --- | --- |
| <success> | <observable result> | <requirement ID> | <slice check ID> |
| <rejection> | <error/result and no unintended mutation> | <requirement ID> | <slice check ID> |

## Stop conditions

- Stop and ask if a cited interface contradicts the approved requirement.
- Stop if a required fact is UNKNOWN or a change would alter protected tests,
  preparation inputs, task inputs or the feature contract.
- Report every actual ordinary extra path for review.

## Slice test review contract

The JSON block must exactly match slice.json.testReview.

```json
{
  "schemaVersion": 1,
  "workflow": "slice-tests",
  "criteria": [
    {
      "id": "slice-test-criterion",
      "requirementIds": ["<requirement-id>"],
      "question": "Does the writable slice test establish the requirement at the cited interface without encoding an unapproved implementation?",
      "interfaces": ["<interface path>"],
      "testPaths": ["<slice test path>"]
    }
  ]
}
```

## Approved slice requirements

The JSON array must exactly match the requirement records referenced by
slice.json.testReview. Copy the matching entries from the delta descriptor.

```json
[
  {
    "spec": "specs/<area>.md",
    "baseSha256": null,
    "operation": "add",
    "id": "<requirement-id>",
    "text": "<approved requirement text>"
  }
]
```

Approval: pending normal task approval.

Evidence: <commands actually run and observed results, or UNKNOWN>.
