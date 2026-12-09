import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { forgetClaudeModels, readClaudeModels } from './claude-models.js';

const LISTED = [
  { value: 'sonnet', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks' },
  { value: 'claude-opus-5', displayName: 'Opus 5' },
  { value: '', displayName: 'Nameless' },
];

describe('the list of Claude models', () => {
  afterEach(forgetClaudeModels);

  it('gives the value to save, a name and what it is for, and asks Claude Code once in ten minutes', async () => {
    let asked = 0;
    let clock = 1000;
    const lister = (): Promise<typeof LISTED> => {
      asked += 1;
      return Promise.resolve(LISTED);
    };
    const first = await readClaudeModels({}, lister, () => clock);
    assert.ok(first.ok);
    assert.deepEqual(first.value.models, [
      { value: 'sonnet', name: 'Sonnet 5.5', about: 'Most efficient for simpler tasks' },
      { value: 'claude-opus-5', name: 'Opus 5', about: '' },
    ]);
    clock += 60_000;
    await readClaudeModels({}, lister, () => clock);
    assert.equal(asked, 1);
    clock += 600_000;
    await readClaudeModels({}, lister, () => clock);
    assert.equal(asked, 2);
  });

  it('says how to sign in when the list cannot be read, and asks again the next time', async () => {
    const failed = await readClaudeModels({}, () => Promise.reject(new Error('not signed in')));
    assert.ok(!failed.ok);
    assert.equal(failed.error.code, 'CLAUDE_MODELS_UNAVAILABLE');
    assert.match(failed.error.message, /not signed in.*run `claude` once/u);
    const empty = await readClaudeModels({}, () => Promise.resolve([]));
    assert.ok(!empty.ok);
    const again = await readClaudeModels({}, () => Promise.resolve(LISTED));
    assert.ok(again.ok);
  });

  it('hands the lister only the plain environment, never a variable of the daemon that was not let through', async () => {
    let seen: Record<string, string> = {};
    await readClaudeModels({ PATH: '/bin', SECRET_TOKEN: 'x' }, (env) => {
      seen = env;
      return Promise.resolve(LISTED);
    });
    assert.equal(seen['SECRET_TOKEN'], undefined);
  });
});
