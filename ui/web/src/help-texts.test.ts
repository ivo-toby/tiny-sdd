import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ActionName } from '../../src/api/contract.js';
import { FIRST_VISIT_HINT, HELP, statusHelpKey } from './help-texts.js';
import { RUNNING_PILL, statusPill } from './rows.js';

const STATUSES = ['pending_approval', 'stale_approval', 'ready', 'blocked', 'accepted', 'stale', 'closed', 'superseded'];
const ACTIONS: readonly ActionName[] = ['approve', 'start', 'stop', 'apply', 'review', 'accept-feature', 'go', 'ok', 'send-back'];
const TERMS = ['your-turn', 'run', 'worker', 'checks', 'allowed', 'protected', 'dependencies', 'brief', 'statuses', 'review-loop', 'review-classes', 'review-threshold'] as const;

describe('help texts', () => {
  it('explain every status pill the page can show', () => {
    const labels = [RUNNING_PILL.label, ...STATUSES.map((status) => statusPill(status).label)];
    for (const label of labels) {
      assert.notEqual(statusHelpKey(label), 'statuses', label);
    }
    assert.equal(statusHelpKey('something new'), 'statuses');
  });

  it('cover every action and every term', () => {
    for (const key of [...ACTIONS, ...TERMS]) {
      assert.ok(key in HELP, key);
    }
  });

  it('are short plain text', () => {
    const texts = Object.values(HELP).flatMap((topic) => [topic.title, ...topic.lines.map((line) => `${line.term ?? ''} ${line.text}`)]);
    for (const text of [...texts, FIRST_VISIT_HINT]) {
      assert.doesNotMatch(text, /[<>]/u, text);
      assert.ok(text.length < 330, text);
    }
    assert.ok(FIRST_VISIT_HINT.split('. ').length <= 4, 'the first-visit hint is three or four sentences');
  });
});
