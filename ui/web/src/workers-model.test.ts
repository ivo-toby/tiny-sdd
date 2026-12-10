import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ProfileOptionsData, WorkerChange, WorkerEntry } from '../../src/api/settings-contract.js';
import type { Failure } from './api.js';
import { buildBody, draftOf, isChanged, launchNote, profileLine, readOnlyReason, refusalField, savedMessage, typeLabel, type WorkerDraft } from './workers-model.js';

const DEFAULT_LIMITS: WorkerEntry['limits'] = { timeoutMs: { value: 600_000, source: 'default' }, maxToolCalls: { value: 100, source: 'default' } };

function worker(overrides: Partial<WorkerEntry> = {}): WorkerEntry {
  return { name: 'coder', type: 'pi', opencodeConfig: null, provider: 'titan', model: 'titan/gemma', profile: { id: 'gemma-v1', status: 'baseline', state: 'measured' }, limits: DEFAULT_LIMITS, isDefault: true, source: 'config.json', launches: [], ...overrides };
}

function refusal(cliCode: string, message: string): Failure {
  return { code: 'TINYSDD_ERROR', message: `tinysdd failed with ${cliCode}: ${message}`, retryAfter: null, cli: { code: cliCode, message } };
}

const TWO: ProfileOptionsData = { model: 'titan/twin', candidates: [{ id: 'a-v1', status: 'baseline', state: 'measured', pass1: null }, { id: 'b-v1', status: 'proposed', state: 'proposed', pass1: null }], warnings: [] };

describe('buildBody', () => {
  it('sends only what differs from the saved worker', () => {
    const saved = worker();
    assert.deepEqual(buildBody(saved, draftOf(saved)), {});
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), model: 'titan/qwen' }), { model: 'titan/qwen' });
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), provider: 'other', model: 'titan/gemma', profile: 'x-v1' }), { provider: 'other', profile: 'x-v1' });
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), model: '  titan/gemma  ' }), {});
  });

  it('sends provider and model of a new worker, and no empty value', () => {
    const blank: WorkerDraft = draftOf(null);
    assert.deepEqual(buildBody(null, { ...blank, provider: 'p', model: 'm' }), { provider: 'p', model: 'm' });
    assert.deepEqual(buildBody(null, { ...blank, model: 'm' }), { model: 'm' });
    assert.equal(isChanged(null, blank), false);
  });

  it('sends the type and the config file of a new OpenCode worker, and of a Pi worker turned into one', () => {
    const blank = draftOf(null);
    assert.deepEqual(buildBody(null, { ...blank, type: 'opencode', opencodeConfig: ' /a/oc.json ', provider: 'p', model: 'm' }), { type: 'opencode', opencodeConfig: '/a/oc.json', provider: 'p', model: 'm' });
    const saved = worker();
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), type: 'opencode', opencodeConfig: '/a/oc.json' }), { type: 'opencode', opencodeConfig: '/a/oc.json' });
    assert.equal(isChanged(null, { ...blank, type: 'opencode' }), true);
  });

  it('sends only the config file of an OpenCode worker whose file changed, and only the type when it becomes Pi', () => {
    const saved = worker({ type: 'opencode', opencodeConfig: '/a/oc.json' });
    assert.deepEqual(buildBody(saved, draftOf(saved)), {});
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), opencodeConfig: '/b/oc.json' }), { opencodeConfig: '/b/oc.json' });
    assert.deepEqual(buildBody(saved, { ...draftOf(saved), type: 'pi' }), { type: 'pi' });
  });

  it('never sends a config file for a Pi draft', () => {
    assert.deepEqual(buildBody(null, { ...draftOf(null), opencodeConfig: '/a/oc.json', provider: 'p', model: 'm' }), { provider: 'p', model: 'm' });
  });
});

describe('typeLabel', () => {
  it('names both worker types and keeps an unknown one as written', () => {
    assert.equal(typeLabel('pi'), 'Pi');
    assert.equal(typeLabel('opencode'), 'OpenCode');
    assert.equal(typeLabel('future'), 'future');
  });
});

describe('refusalField', () => {
  it('puts a profile refusal at the profile, a name refusal at the name, a worker refusal at the row', () => {
    assert.equal(refusalField(refusal('PROFILE_MATCH_AMBIGUOUS', 'x')), 'profile');
    assert.equal(refusalField(refusal('PROFILE_ROUTE_MISMATCH', 'x')), 'profile');
    assert.equal(refusalField(refusal('INVALID_TASK_ID', 'x')), 'name');
    for (const code of ['WORKER_LAUNCH_RUNNING', 'WORKER_IS_DEFAULT', 'WORKER_IN_USE', 'WORKER_REFERENCED', 'WORKER_LOCAL_OVERRIDE', 'WORKER_NOT_FOUND']) {
      assert.equal(refusalField(refusal(code, 'x')), 'row', code);
    }
  });

  it('finds the field an argument error names, and the daemon own refusal of a body', () => {
    assert.equal(refusalField(refusal('INVALID_ARGUMENT', 'worker x does not exist; worker set needs --provider and --model to create it')), 'provider');
    assert.equal(refusalField(refusal('INVALID_ARGUMENT', 'an OpenCode worker needs --opencode-config, an absolute path to the OpenCode config file that defines the provider')), 'opencodeConfig');
    assert.equal(refusalField(refusal('INVALID_ARGUMENT', '--type must be pi or opencode')), 'type');
    assert.equal(refusalField(refusal('INVALID_ARGUMENT', 'model must be nonempty')), 'model');
    assert.equal(refusalField({ code: 'INVALID_BODY', message: '"model" must be one word', retryAfter: null }), 'model');
    assert.equal(refusalField({ code: 'NETWORK', message: 'The daemon cannot be reached.', retryAfter: null }), 'row');
  });
});

describe('profileLine', () => {
  it('says what the saved profile is while the model is unchanged', () => {
    assert.match(profileLine({ saved: worker(), draft: draftOf(worker()), options: null }).text, /Profile gemma-v1, measured \(baseline\)\./u);
    const proposed = worker({ profile: { id: 'p-v1', status: 'proposed', state: 'proposed' } });
    assert.equal(profileLine({ saved: proposed, draft: draftOf(proposed), options: null }).state, 'proposed');
    const none = worker({ profile: null });
    const line = profileLine({ saved: none, draft: draftOf(none), options: null });
    assert.equal(line.state, 'absent');
    assert.match(line.text, /none are made up/u);
  });

  it('follows the CLI for a changed model: waiting, one profile, none, several', () => {
    const draft: WorkerDraft = { ...draftOf(worker()), model: 'titan/twin' };
    assert.match(profileLine({ saved: worker(), draft, options: null }).text, /Looking for a profile/u);
    assert.match(profileLine({ saved: worker(), draft, options: { ...TWO, model: 'other' } }).text, /Looking for a profile/u);
    const one = profileLine({ saved: worker(), draft, options: { ...TWO, candidates: TWO.candidates.slice(0, 1) } });
    assert.deepEqual([one.state, one.choose.length], ['measured', 0]);
    assert.match(one.text, /Will use profile a-v1, measured/u);
    const none = profileLine({ saved: worker(), draft, options: { ...TWO, candidates: [] } });
    assert.equal(none.state, 'absent');
    assert.match(none.text, /No profile is measured on this model.*none are made up/u);
    const several = profileLine({ saved: worker(), draft, options: TWO });
    assert.deepEqual([several.state, several.choose.length], ['unknown', 2]);
    const picked = profileLine({ saved: worker(), draft: { ...draft, profile: 'b-v1' }, options: TWO });
    assert.deepEqual([picked.state, picked.choose.length], ['proposed', 2]);
    assert.match(picked.text, /Will use profile b-v1, proposed/u);
  });

  it('asks for a model before it can say anything for a new worker', () => {
    assert.match(profileLine({ saved: null, draft: draftOf(null), options: null }).text, /Choose a model/u);
  });
});

describe('messages', () => {
  const change: WorkerChange = { worker: 'coder', created: false, changed: true, profile: { selectedBy: 'route', id: 'a-v1', status: 'baseline', state: 'measured', previous: null }, warnings: ['mind this'] };

  it('says that a change takes effect at the next worker start, and repeats the CLI warnings', () => {
    const text = savedMessage(change);
    assert.match(text, /^Saved worker coder\. It takes effect at the next worker start/u);
    assert.match(text, /Profile a-v1 \(measured\)\. mind this$/u);
    assert.match(savedMessage({ ...change, created: true }), /^Added worker coder\./u);
    assert.equal(savedMessage({ ...change, changed: false }), 'Nothing changed for coder.');
    assert.match(savedMessage({ ...change, profile: { ...change.profile, id: null, state: 'absent' } }), /The worker has no profile\./u);
  });

  it('names a running launch and why a row cannot be edited', () => {
    assert.equal(launchNote(worker()), null);
    assert.match(launchNote(worker({ launches: [{ id: 'launch-1', task: 't' }, { id: 'launch-2', task: 'u' }] })) ?? '', /launch-1 for task t and 1 more\)\. The CLI refuses/u);
    assert.equal(readOnlyReason(worker(), true, null), null);
    assert.equal(readOnlyReason(worker(), false, 'upgrade the CLI'), 'upgrade the CLI');
    assert.match(readOnlyReason(worker({ source: 'config.local.json' }), true, null) ?? '', /config\.local\.json/u);
  });
});
