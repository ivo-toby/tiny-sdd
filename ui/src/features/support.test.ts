import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ok, type Result } from '../result.js';
import { CHANGE_SUBCOMMANDS } from '../tinysdd/parse-change.js';
import { createSupportProbe, unsupported, unsupportedMessage } from './support.js';

const BINARY = { path: '/usr/bin/tinysdd', version: '0.4.0' };

function probe(answers: string[][], clock: { at: number }): { readonly calls: () => number; readonly probe: ReturnType<typeof createSupportProbe> } {
  let calls = 0;
  const client = {
    changeCommands: (): Promise<Result<readonly string[]>> => {
      const answer = answers[Math.min(calls, answers.length - 1)] ?? [];
      calls += 1;
      return Promise.resolve(ok(answer));
    },
  };
  return { calls: () => calls, probe: createSupportProbe({ client, binary: BINARY, now: () => clock.at, retryMs: 1000 }) };
}

describe('the check for the change commands of the CLI', () => {
  it('names every missing subcommand of an old CLI, and the upgrade to make', async () => {
    const clock = { at: 0 };
    const { probe: support } = probe([['validate', 'export']], clock);
    const state = await support.check('/p');
    assert.ok(state.ok);
    assert.equal(state.value.ok, false);
    assert.deepEqual(state.value.missing, [...CHANGE_SUBCOMMANDS]);
    assert.match(state.value.message ?? '', /upgrade the CLI/u);
    assert.match(state.value.message ?? '', /0\.4\.0/u);
    const refusal = unsupported(state.value);
    assert.ok(!refusal.ok);
    assert.equal(refusal.error.code, 'TINYSDD_CHANGE_UNSUPPORTED');
  });

  it('remembers a supported CLI for good, and asks an unsupported one again only after the retry time', async () => {
    const clock = { at: 0 };
    const old = probe([['validate'], [...CHANGE_SUBCOMMANDS, 'validate']], clock);
    assert.equal((await old.probe.check('/p')).ok && old.calls(), 1);
    await old.probe.check('/p');
    assert.equal(old.calls(), 1);
    clock.at = 1500;
    const upgraded = await old.probe.check('/p');
    assert.equal(old.calls(), 2);
    assert.ok(upgraded.ok && upgraded.value.ok);
    clock.at = 10_000_000;
    await old.probe.check('/p');
    assert.equal(old.calls(), 2);
    assert.equal(old.probe.last()?.ok, true);
  });

  it('says in one sentence which subcommands are missing', () => {
    assert.match(unsupportedMessage(BINARY, ['new', 'list']), /`change new`, `change list`/u);
  });
});
