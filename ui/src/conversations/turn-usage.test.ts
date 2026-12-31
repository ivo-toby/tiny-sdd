import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { makeClaudeRig, type ClaudeRig } from './claude-test-support.js';
import type { ControllerHarness, HarnessStartOptions, TurnUsage } from './harness.js';
import { createPiHarnessFactory } from './pi-harness.js';
import { PiUsageMeter } from './pi-usage.js';
import { controllerEnv, resolveController } from './settings.js';
import { makeFixture, PROMPT_FILE, until, type Fixture } from './test-support.js';

const open: ControllerHarness[] = [];
const rigs: ClaudeRig[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((harness) => harness.stop()));
  for (const rig of rigs.splice(0)) {
    await Promise.all(rig.open.map((harness) => harness.stop()));
  }
});

function piOptions(fixture: Fixture, session: string, env: Record<string, string> = {}): HarnessStartOptions {
  const settings = resolveController({ ...fixture.config, envPassthrough: Object.keys(env) }, undefined);
  assert.ok(settings.ok);
  return { cwd: fixture.project, sessionFile: join(fixture.root, `${session}.jsonl`), settings: settings.value, promptFile: PROMPT_FILE, env: controllerEnv({ PATH: process.env['PATH'], HOME: fixture.root, ...env }, settings.value.envPassthrough) };
}

async function piTurn(start: HarnessStartOptions, text: string): Promise<TurnUsage | null> {
  const events: ConversationEvent[] = [];
  const harness = createPiHarnessFactory({ graceMs: 300 })(start, { onEvent: (event) => events.push(event), onExit: () => undefined });
  open.push(harness);
  const began = await harness.start();
  assert.ok(began.ok);
  await harness.send(text, 'prompt');
  await until(() => events.some((event) => event.type === 'turn_settled'));
  const usage = await harness.turnUsage();
  assert.ok(usage.ok);
  await harness.stop();
  return usage.value;
}

const ONE_CALL: TurnUsage = { input: 120, output: 30, cacheRead: 0, cacheWrite: 0, cacheObserved: false, reasoning: null, costUsd: 0.0021 };

describe('the use of one turn, read from Pi', () => {
  it('sums what the turn reported: the first turn of a session', async () => {
    assert.deepEqual(await piTurn(piOptions(makeFixture(), 'first'), 'hello'), ONE_CALL);
  });

  it('counts only the new turn of a resumed session, never the earlier ones again', async () => {
    const fixture = makeFixture();
    const start = piOptions(fixture, 'resumed');
    assert.deepEqual(await piTurn(start, 'one'), ONE_CALL);
    assert.deepEqual(await piTurn(start, 'two'), ONE_CALL);
    // A third turn on the same session still reports one call, though the session now holds three.
    assert.deepEqual(await piTurn(start, 'three'), ONE_CALL);
  });

  it('counts a model call that Pi retried inside the turn, each call that reported tokens', async () => {
    const usage = await piTurn(piOptions(makeFixture(), 'retried'), 'please retry');
    assert.deepEqual(usage, { input: 170, output: 30, cacheRead: 0, cacheWrite: 0, cacheObserved: false, reasoning: null, costUsd: 0.0042 });
  });

  it('adds the calls of a turn that used a tool', async () => {
    const usage = await piTurn(piOptions(makeFixture(), 'tool'), 'use the tool');
    assert.deepEqual(usage, { input: 240, output: 60, cacheRead: 0, cacheWrite: 0, cacheObserved: false, reasoning: null, costUsd: 0.0042 });
  });

  it('reports what a failed turn used until it failed', async () => {
    const usage = await piTurn(piOptions(makeFixture(), 'failed'), 'this will error');
    assert.deepEqual(usage, { input: 40, output: 0, cacheRead: 0, cacheWrite: 0, cacheObserved: false, reasoning: null, costUsd: 0.0021 });
  });

  it('is unknown, not zero, when the model reported no usage', async () => {
    const usage = await piTurn(piOptions(makeFixture(), 'silent', { FAKE_PI_NO_USAGE: '1' }), 'hello');
    assert.equal(usage, null);
  });
});

describe('the Pi usage meter', () => {
  it('reads message_end records of assistant messages only, with a cost only when the model priced it', () => {
    const meter = new PiUsageMeter();
    meter.see({ type: 'message_end', message: { role: 'user', usage: { input: 999, output: 999 } } });
    meter.see({ type: 'message_update', message: { role: 'assistant', usage: { input: 999, output: 999 } } });
    meter.see({ type: 'message_end', message: { role: 'assistant', usage: { input: 10, output: 2, cacheRead: 5, cacheWrite: 1, cost: { total: 0 } } } });
    assert.deepEqual(meter.usage(), { input: 10, output: 2, cacheRead: 5, cacheWrite: 1, cacheObserved: true, reasoning: null, costUsd: null });
    meter.reset();
    assert.equal(meter.usage(), null);
  });

  it('counts a message that has an id once', () => {
    const meter = new PiUsageMeter();
    const record = { type: 'message_end', message: { id: 'm1', role: 'assistant', usage: { input: 7, output: 1 } } };
    meter.see(record);
    meter.see(record);
    assert.equal(meter.usage()?.input, 7);
  });

  it('ignores numbers that are not counts', () => {
    const meter = new PiUsageMeter();
    meter.see({ type: 'message_end', message: { role: 'assistant', usage: { input: 'many', output: -4, cacheRead: Number.NaN } } });
    assert.equal(meter.usage(), null);
  });
});

describe('the use of one turn, read from Claude', () => {
  async function claudeTurn(text: string): Promise<TurnUsage | null> {
    const rig = makeClaudeRig();
    rigs.push(rig);
    const harness = rig.make(rig.options('usage'));
    const began = await harness.start();
    assert.ok(began.ok);
    await harness.send(text, 'prompt');
    await until(() => rig.events.some((event) => event.type === 'turn_settled'));
    const usage = await harness.turnUsage();
    assert.ok(usage.ok);
    return usage.value;
  }

  it('comes from the result message: input, output, both cache counts and the cost the SDK estimated', async () => {
    assert.deepEqual(await claudeTurn('hello'), { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, cacheObserved: true, reasoning: null, costUsd: 0.0123 });
  });

  it('keeps what a failed call used', async () => {
    assert.deepEqual(await claudeTurn('error'), { input: 10, output: 5, cacheRead: 3, cacheWrite: 2, cacheObserved: true, reasoning: null, costUsd: 0.0123 });
  });

  it('is unknown after a turn that was cut off and reported nothing', async () => {
    const rig = makeClaudeRig();
    rigs.push(rig);
    const harness = rig.make(rig.options('cut'));
    const began = await harness.start();
    assert.ok(began.ok);
    await harness.send('slow', 'prompt');
    await until(() => rig.events.some((event) => event.type === 'turn_started'));
    await harness.abort();
    const usage = await harness.turnUsage();
    assert.ok(usage.ok);
    assert.equal(usage.value, null);
  });
});
