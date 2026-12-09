import { readFileSync, writeFileSync } from 'node:fs';
import type { ConversationStep } from '../api/conversation-contract.js';
import { describeError, fail, ok, type Result } from '../result.js';

const PRIVATE_FILE_MODE = 0o600;

const STEPS: Readonly<Record<ConversationStep, { readonly n: number; readonly name: string; readonly about: string; readonly read: string }>> = {
  idea: { n: 1, name: 'The idea', about: 'an interview turned one sentence into a first brief', read: 'proposal.md, when it exists' },
  brief: { n: 2, name: 'What it does', about: 'the brief (proposal.md) is written, checked by a reviewer and approved by the operator', read: 'proposal.md' },
  design: { n: 3, name: 'How it is built', about: 'the design (design.md and feature-checks.json) is written, checked and approved', read: 'proposal.md, then design.md and feature-checks.json' },
  slices: { n: 4, name: 'The parts', about: 'the plan of parts (change.json and the folders under slices/) is written, checked and approved, and its tasks are registered', read: 'proposal.md and design.md, then change.json and the folders under slices/' },
  build: { n: 5, name: 'Building', about: 'workers implement the parts as tasks, each reviewed, verified and applied', read: 'proposal.md, design.md and change.json, then the tasks with `tinysdd status`' },
  accepted: { n: 6, name: 'Done', about: 'the feature is accepted', read: 'proposal.md, design.md and change.json' },
};

/** What a conversation opened from a feature page must know: which feature, which step, where its files are. */
export function stepContext(feature: string, step: ConversationStep): string {
  const at = STEPS[step];
  return [
    '## Where the operator is',
    '',
    'The operator opened this conversation from the page of one feature, at one step of it. Unless they say otherwise, every question is about this feature and this step.',
    '',
    `- Feature (the change id): ${feature}`,
    `- Step ${String(at.n)} of 6, "${at.name}": ${at.about}.`,
    `- The files of this feature are in changes/${feature}/: proposal.md is the brief (what it does), design.md and feature-checks.json are the design (how it is built), change.json and slices/ are the plan of parts.`,
    `- The reports of the reviews are in docs/reviews/features/${feature}/.`,
    '',
    `Before your first answer, read ${at.read} in changes/${feature}/, so you know what the feature is about. Do not ask the operator what the feature is or which step they are in.`,
    '',
    'On the page a writer writes these documents, a reviewer checks them and the operator approves them. Explain, compare and advise. Change one of these files only when the operator asks you to, and never approve or skip a document for them.',
    '',
  ].join('\n');
}

/** Writes the prompt of one conversation: the controller's prompt with the step's context after it. */
export function writeStepPrompt(basePromptFile: string, target: string, feature: string, step: ConversationStep): Result<string> {
  try {
    writeFileSync(target, `${readFileSync(basePromptFile, 'utf8').trimEnd()}\n\n${stepContext(feature, step)}`, { mode: PRIVATE_FILE_MODE });
    return ok(target);
  } catch (error) {
    return fail('CONVERSATION_IO', `Cannot write the prompt of this conversation to ${target}: ${describeError(error)}`);
  }
}
