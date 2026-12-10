import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTinysddClient } from './client.js';
import { createStub } from './stub-binary.js';

const PROJECT = '/projects/demo';
const SET_OUTPUT = 'handmade-action-done.json';

function client(stub: ReturnType<typeof createStub>): ReturnType<typeof createTinysddClient> {
  return createTinysddClient({ binary: stub.path, timeoutMs: 10_000 });
}

describe('client worker commands', () => {
  it('sends only the keys that were given, each as --key=value so a leading dash is no flag', async () => {
    const stub = createStub();
    stub.set({ replay: { 'worker set': SET_OUTPUT, 'worker remove': SET_OUTPUT, 'worker default': SET_OUTPUT, models: 'handmade-models.json' } });
    const worker = client(stub);
    await worker.workerSet(PROJECT, { name: 'coder', model: '-weird' });
    await worker.workerSet(PROJECT, { name: 'coder', provider: 'titan', model: 'titan/x', profile: 'p-v1' });
    await worker.workerSet(PROJECT, { name: 'oc', type: 'opencode', opencodeConfig: '/a b/opencode.json', provider: 'lab', model: 'm' });
    await worker.workerSet(PROJECT, { name: 'coder', timeoutMs: 1_800_000, maxToolCalls: 'default' });
    await worker.workerRemove(PROJECT, 'old');
    await worker.workerDefault(PROJECT, 'coder');
    await worker.routeProfiles(PROJECT, 'titan/x');
    await worker.workerProfile(PROJECT, 'coder');
    assert.deepEqual(stub.calls(), [
      ['--json', '--project', PROJECT, 'worker', 'set', '--worker=coder', '--model=-weird'],
      ['--json', '--project', PROJECT, 'worker', 'set', '--worker=coder', '--provider=titan', '--model=titan/x', '--profile=p-v1'],
      ['--json', '--project', PROJECT, 'worker', 'set', '--worker=oc', '--type=opencode', '--opencode-config=/a b/opencode.json', '--provider=lab', '--model=m'],
      ['--json', '--project', PROJECT, 'worker', 'set', '--worker=coder', '--timeout-ms=1800000', '--max-tool-calls=default'],
      ['--json', '--project', PROJECT, 'worker', 'remove', '--worker=old'],
      ['--json', '--project', PROJECT, 'worker', 'default', '--worker=coder'],
      ['--json', '--project', PROJECT, 'models', '--route=titan/x'],
      ['--json', '--project', PROJECT, 'config', 'show', '--worker=coder'],
    ]);
  });

  it('returns a refusal of the CLI with its own code, and asks for no profiles without a model', async () => {
    const stub = createStub();
    stub.set({ mode: 'error', errorCode: 'WORKER_IS_DEFAULT' });
    const refused = await client(stub).workerRemove(PROJECT, 'coder');
    assert.ok(!refused.ok);
    assert.equal(refused.error.code, 'TINYSDD_ERROR');
    assert.equal(refused.error.cli?.code, 'WORKER_IS_DEFAULT');
    const none = await client(stub).routeProfiles(PROJECT, '');
    assert.ok(!none.ok);
    assert.equal(none.error.code, 'INVALID_QUERY');
  });
});
