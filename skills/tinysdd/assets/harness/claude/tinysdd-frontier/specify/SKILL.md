---
name: tinysdd-specify
description: Write a grounded TinySDD feature proposal with clarifications, observable requirements and explicit unknowns.
---

# TinySDD specify

Use this skill for the specify phase of the frontier workflow. It writes the
proposal for one bounded change; it does not design implementation, create
worker tasks, request a provider, or grant approval.

Start from the [proposal template](../templates/proposal.md) and keep the
shared [phase workflow reference](../references/phase-workflow.md) nearby.

If the project has an adopted constitution, load
[the constitution skill](../../../../constitution/SKILL.md) first. Treat its
approved principles as cited project design guidance, and record conflicts or
semantic uncertainty for operator review. Do not add a constitution reference
or infer adoption merely because the recommended files exist.

Read the repository instructions, the requested behavior, relevant callers and
existing checks. Trace the current behavior before drafting. Keep source facts,
proposed decisions and UNKNOWN facts in separate sections. An UNKNOWN must say
which check or operator decision would resolve it. Do not convert a familiar
pattern or a model suggestion into a requirement.

Create the change first with `tinysdd change new --id ID --title TEXT`. Then
write changes/<change-id>/proposal.md using the proposal template. Give every requirement and acceptance criterion a stable slug or ID
because the delta and integration descriptors refer to those IDs. Describe:

- observable success, rejection and preserved state;
- compatibility and security boundaries;
- explicit exclusions;
- exact sources, callers and checks;
- questions whose answers would change behavior.

Ask the operator one question per turn when answers affect product meaning,
acceptance, permissions, or data preservation. Give two to four real
alternatives, and add "You decide and write it down". Stop when enough is known,
at most 8 questions by default. The operator can stop at any time. Keep the
unanswered items visible under "Open questions"; do not silently choose a
default. See step a of [the whole workflow](../../../../../references/whole-workflow.md). Strong review of the proposal
is a conversation decision, not a frontmatter flag.

Finish this phase with the proposal path, source citations, unresolved
UNKNOWNs, proposed decisions and the exact checks still needed. Run review rounds
on the proposal. The operator approves it with `tinysdd change approve --id ID
--doc brief --by OPERATOR --digest DIGEST`, and not before. Do not write
design.md, deltas, slice descriptors, implementation code or tests in this
phase. If the requested change is larger than a bounded feature, return to the
operator with the concrete split or scope decision required.
