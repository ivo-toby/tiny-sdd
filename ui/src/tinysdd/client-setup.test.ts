import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { createTinysddClient } from './client.js';
import { createStub, REAL_CLI } from './stub-binary.js';

const PROJECT = '/projects/demo';

describe('client init and models', () => {
  it('asks for the models of the project and returns the profiles', async () => {
    const stub = createStub();
    const result = await createTinysddClient({ binary: stub.path, timeoutMs: 10_000 }).models(PROJECT);
    assert.ok(result.ok);
    assert.equal(result.value.profiles.length, 3);
    assert.deepEqual(stub.calls(), [['--json', '--project', PROJECT, 'models']]);
  });

  it('runs init without flags when no worker is chosen, and with all flags when one is', async () => {
    const stub = createStub();
    stub.set({ replay: { init: 'handmade-models.json' } });
    const client = createTinysddClient({ binary: stub.path, timeoutMs: 10_000 });
    await client.init(PROJECT);
    await client.init(PROJECT, { name: 'coder', provider: 'titan', model: 'titan/x', profile: 'p-v1' });
    await client.init(PROJECT, { name: 'coder', provider: 'titan', model: 'titan/x' });
    assert.deepEqual(stub.calls(), [
      ['--json', '--project', PROJECT, 'init'],
      ['--json', '--project', PROJECT, 'init', '--worker', 'coder', '--provider', 'titan', '--model', 'titan/x', '--profile', 'p-v1'],
      ['--json', '--project', PROJECT, 'init', '--worker', 'coder', '--provider', 'titan', '--model', 'titan/x'],
    ]);
  });

  it('returns the CLI error of a refused init unchanged', async () => {
    const stub = createStub();
    stub.set({ mode: 'error', errorCode: 'PROFILE_MATCH_AMBIGUOUS' });
    const result = await createTinysddClient({ binary: stub.path, timeoutMs: 10_000 }).init(PROJECT);
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'TINYSDD_ERROR');
    assert.equal(result.error.cli?.code, 'PROFILE_MATCH_AMBIGUOUS');
  });

  it('creates the config through the real CLI', async () => {
    const stub = createStub();
    stub.set({ passthrough: { init: REAL_CLI } });
    const project = join(makeTempDir(), 'app');
    mkdirSync(project);
    const result = await createTinysddClient({ binary: stub.path, timeoutMs: 20_000 }).init(project);
    assert.deepEqual(result, { ok: true, value: { configCreated: true, profile: null } });
    assert.ok(existsSync(join(project, '.tinysdd', 'config.json')));
  });
});
