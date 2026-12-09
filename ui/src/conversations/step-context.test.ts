import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { stepContext, writeStepPrompt } from './step-context.js';

describe('the context of a conversation opened from a feature page', () => {
  it('names the feature, the step in plain words, and the files to read first', () => {
    const text = stepContext('image-upload', 'brief');
    assert.match(text, /Feature \(the change id\): image-upload/u);
    assert.match(text, /Step 2 of 6, "What it does"/u);
    assert.match(text, /read proposal\.md in changes\/image-upload\//u);
    assert.match(text, /Do not ask the operator what the feature is/u);
    assert.match(stepContext('image-upload', 'design'), /Step 3 of 6.*design\.md and feature-checks\.json/su);
  });

  it('writes the controller prompt with the context after it, and reports a prompt it cannot write', () => {
    const root = mkdtempSync(join(tmpdir(), 'tiny-sdd-ui-step-'));
    const base = join(root, 'base.md');
    writeFileSync(base, 'You are the controlling agent.\n');
    const written = writeStepPrompt(base, join(root, 'c1.jsonl.prompt.md'), 'image-upload', 'slices');
    assert.ok(written.ok);
    const text = readFileSync(written.value, 'utf8');
    assert.ok(text.startsWith('You are the controlling agent.\n\n## Where the operator is'));
    assert.match(text, /Step 4 of 6, "The parts"/u);
    const failed = writeStepPrompt(join(root, 'missing.md'), join(root, 'x.md'), 'image-upload', 'brief');
    assert.ok(!failed.ok);
    assert.equal(failed.error.code, 'CONVERSATION_IO');
  });
});
