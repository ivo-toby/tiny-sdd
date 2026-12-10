import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WorkerEntry } from '../../src/api/settings-contract.js';
import { limitsBody, limitsDraftOf, limitsProblem, limitsSummary, minutesText, placeholderOf } from './workers-limits.js';
import { buildBody, draftOf, isChanged, refusalField } from './workers-model.js';
import type { Failure } from './api.js';

type Limits = WorkerEntry['limits'];

const DEFAULTS: Limits = { timeoutMs: { value: 600_000, source: 'default' }, maxToolCalls: { value: 100, source: 'default' } };
const OWN: Limits = { timeoutMs: { value: 1_800_000, source: 'worker' }, maxToolCalls: { value: 250, source: 'worker' } };

function worker(limits: Limits): WorkerEntry {
  return { name: 'coder', type: 'pi', opencodeConfig: null, provider: 'titan', model: 'm', profile: null, limits, isDefault: true, source: 'config.json', launches: [] };
}

function refusal(code: string, message: string): Failure {
  return { code: 'TINYSDD_ERROR', message, retryAfter: null, cli: { code, message } };
}

describe('the limits draft', () => {
  it('starts empty where a default or a profile applies, and with the worker own value where it has one', () => {
    assert.deepEqual(limitsDraftOf(worker(DEFAULTS)), { timeoutMinutes: '', maxToolCalls: '' });
    assert.deepEqual(limitsDraftOf(worker({ ...DEFAULTS, timeoutMs: { value: 120_000, source: 'profile' } })), { timeoutMinutes: '', maxToolCalls: '' });
    assert.deepEqual(limitsDraftOf(worker(OWN)), { timeoutMinutes: '30', maxToolCalls: '250' });
    assert.deepEqual(limitsDraftOf(null), { timeoutMinutes: '', maxToolCalls: '' });
  });

  it('turns whole minutes into milliseconds and sends only what changed', () => {
    const saved = worker(DEFAULTS);
    assert.deepEqual(limitsBody(saved, limitsDraftOf(saved)), {});
    assert.deepEqual(limitsBody(saved, { timeoutMinutes: '45', maxToolCalls: '' }), { timeoutMs: 2_700_000 });
    assert.deepEqual(limitsBody(saved, { timeoutMinutes: ' 45 ', maxToolCalls: '300' }), { timeoutMs: 2_700_000, maxToolCalls: 300 });
    assert.deepEqual(limitsBody(null, { timeoutMinutes: '', maxToolCalls: '' }), {});
  });

  it('asks for the default by emptying a saved value', () => {
    const saved = worker(OWN);
    assert.deepEqual(limitsBody(saved, { timeoutMinutes: '', maxToolCalls: '250' }), { timeoutMs: null });
    assert.deepEqual(limitsBody(saved, { timeoutMinutes: '30', maxToolCalls: '' }), { maxToolCalls: null });
  });

  it('is part of the worker draft: a change makes the row dirty, and an untouched row sends no limit', () => {
    const saved = worker(OWN);
    assert.equal(isChanged(saved, draftOf(saved)), false);
    assert.equal(isChanged(saved, { ...draftOf(saved), timeoutMinutes: '31' }), true);
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), timeoutMinutes: '31', model: 'other' }), { model: 'other', timeoutMs: 1_860_000 });
  });

  it('passes text that is not a whole number through, so it is never taken for a limit', () => {
    assert.deepEqual(limitsBody(worker(DEFAULTS), { timeoutMinutes: '1.5', maxToolCalls: '' }), { timeoutMs: '1.5' });
  });
});

describe('limitsProblem', () => {
  const saved = worker(DEFAULTS);

  it('accepts empty (the default), whole minutes from 1 to 60 and whole tool calls', () => {
    assert.equal(limitsProblem(saved, { timeoutMinutes: '60', maxToolCalls: '10000' }), null);
    assert.equal(limitsProblem(saved, { timeoutMinutes: '1', maxToolCalls: '1' }), null);
    assert.equal(limitsProblem(saved, { timeoutMinutes: '', maxToolCalls: '' }), null);
  });

  it('refuses a fraction, zero and more than an hour, next to the time field', () => {
    for (const text of ['1.5', '0', '61', '-3', 'ten', '1e2']) {
      const problem = limitsProblem(saved, { timeoutMinutes: text, maxToolCalls: '' });
      assert.ok(problem !== null, text);
      assert.equal(problem.field, 'timeoutMinutes', text);
      assert.match(problem.message, /Whole minutes from 1 to 60/u);
    }
  });

  it('refuses a tool call count that is not a whole number of at least 1', () => {
    for (const text of ['0', '2.5', '-1', 'many']) {
      assert.equal(limitsProblem(saved, { timeoutMinutes: '', maxToolCalls: text })?.field, 'maxToolCalls', text);
    }
  });

  it('leaves a value alone that was not touched, even when it was edited by hand to a fraction', () => {
    const odd = worker({ ...OWN, timeoutMs: { value: 90_000, source: 'worker' } });
    assert.equal(limitsProblem(odd, limitsDraftOf(odd)), null);
  });
});

describe('what the limits say', () => {
  it('names minutes without noise', () => {
    assert.equal(minutesText(600_000), '10');
    assert.equal(minutesText(90_000), '1.5');
  });

  it('shows the default, or the profile value, while a field is empty', () => {
    assert.equal(placeholderOf(undefined, 600_000, minutesText), '10');
    assert.equal(placeholderOf({ value: 120_000, source: 'profile' }, 600_000, minutesText), '2');
    assert.equal(placeholderOf({ value: 1_800_000, source: 'worker' }, 600_000, minutesText), '10');
  });

  it('summarises what applies and where it comes from', () => {
    assert.equal(limitsSummary(worker(DEFAULTS)), '10 min (default), 100 tool calls (default)');
    assert.equal(limitsSummary(worker(OWN)), '30 min, 250 tool calls');
    assert.equal(limitsSummary(null), '10 minutes, 100 tool calls (defaults)');
    assert.equal(limitsSummary(worker({ timeoutMs: { value: 120_000, source: 'profile' }, maxToolCalls: { value: null, source: 'default' } })), '2 min (from the profile), 100 tool calls (default)');
  });
});

describe('a refusal about a limit', () => {
  it('goes to the field it names', () => {
    assert.equal(refusalField(refusal('INVALID_ARGUMENT', '--timeout-ms must be a whole number from 1 to 3600000, or "default" to use the default')), 'timeoutMinutes');
    assert.equal(refusalField(refusal('INVALID_ARGUMENT', '--max-tool-calls must be a whole number from 1 to 10000, or "default" to use the default')), 'maxToolCalls');
    assert.equal(refusalField(refusal('CONFIG_INVALID', 'workers.coder.limits.firstWriteMs must be a positive integer below timeoutMs')), 'row');
    assert.equal(refusalField(refusal('INVALID_BODY', '"timeoutMs" must be a whole number of at least 1, or null to use the default.')), 'timeoutMinutes');
  });
});
