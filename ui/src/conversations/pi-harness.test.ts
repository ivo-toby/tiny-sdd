import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { ConversationEvent } from '../api/conversation-contract.js';
import type { ControllerHarness, ExitInfo, HarnessStartOptions } from './harness.js';
import { createPiHarnessFactory } from './pi-harness.js';
import { controllerEnv, resolveController } from './settings.js';
import { makeFixture, PROMPT_FILE, readInvocation, until, type Fixture } from './test-support.js';

interface Running {
  readonly harness: ControllerHarness;
  readonly events: ConversationEvent[];
  readonly exits: ExitInfo[];
  readonly options: HarnessStartOptions;
}

const open: ControllerHarness[] = [];

function options(fixture: Fixture, name: string, extra: Partial<Fixture['config']> = {}, env: Record<string, string | undefined> = {}): HarnessStartOptions {
  const settings = resolveController({ ...fixture.config, ...extra }, undefined);
  assert.ok(settings.ok);
  return { cwd: fixture.project, sessionFile: join(fixture.root, `${name}.jsonl`), settings: settings.value, promptFile: PROMPT_FILE, env: controllerEnv({ PATH: process.env['PATH'], HOME: fixture.root, ...env }, settings.value.envPassthrough) };
}

function create(start: HarnessStartOptions): Running {
  const events: ConversationEvent[] = [];
  const exits: ExitInfo[] = [];
  const harness = createPiHarnessFactory({ graceMs: 300 })(start, { onEvent: (event) => events.push(event), onExit: (info) => exits.push(info) });
  open.push(harness);
  return { harness, events, exits, options: start };
}

async function started(start: HarnessStartOptions): Promise<Running> {
  const running = create(start);
  const result = await running.harness.start();
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return running;
}

const types = (events: readonly ConversationEvent[]): string[] => events.map((event) => event.type);

afterEach(async () => {
  await Promise.all(open.splice(0).map((harness) => harness.stop()));
});

describe('the Pi harness against the fake Pi', () => {
  it('starts Pi with the documented command line, the project as cwd and exactly the allowed environment', async () => {
    const fixture = makeFixture({ envPassthrough: ['NAMED_KEY', 'NAMED_BUT_UNSET'], thinking: 'high' });
    const start = options(fixture, 'a', { thinking: 'high', envPassthrough: ['NAMED_KEY', 'NAMED_BUT_UNSET'] }, { NAMED_KEY: 'v', UNNAMED_SECRET: 's', PI_CODING_AGENT_DIR: '/pi-dir' });
    await started(start);
    const seen = readInvocation(start.sessionFile);
    assert.deepEqual(seen.argv, [
      '--mode', 'rpc', '--session', start.sessionFile, '--provider', 'test-provider', '--model', 'test-model', '--thinking', 'high',
      '--no-extensions', '--no-mcp', '--no-prompt-templates', '--no-skills', '--skill', fixture.skillPath,
      '--tools', 'read,bash,edit,write,grep,find,ls', '--no-approve', '--append-system-prompt', PROMPT_FILE,
    ]);
    assert.deepEqual(seen.envKeys, ['HOME', 'NAMED_KEY', 'PATH', 'PI_CODING_AGENT_DIR']);
    assert.equal(seen.cwd, fixture.project);
  });

  it('streams a reply as normalized events', async () => {
    const running = await started(options(makeFixture(), 'b'));
    const sent = await running.harness.send('hello there', 'prompt');
    assert.ok(sent.ok);
    assert.equal(sent.value, 'started');
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    assert.deepEqual(types(running.events), ['turn_started', 'user_message', 'text_delta', 'text_delta', 'text_delta', 'text_final', 'turn_settled']);
    const final = running.events.find((event) => event.type === 'text_final');
    assert.equal(final?.type === 'text_final' ? final.text : '', 'Hello, you said: hello there');
  });

  it('keeps U+2028 inside a reply intact', async () => {
    const running = await started(options(makeFixture(), 'c'));
    await running.harness.send('unicode please', 'prompt');
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    const final = running.events.find((event) => event.type === 'text_final');
    assert.equal(final?.type === 'text_final' ? final.text : '', 'a b c');
  });

  it('reports reasoning and a tinysdd tool call with its result', async () => {
    const running = await started(options(makeFixture(), 'd'));
    await running.harness.send('use the tool', 'prompt');
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    const started1 = running.events.find((event) => event.type === 'tool_started');
    const ended = running.events.find((event) => event.type === 'tool_ended');
    assert.deepEqual(started1, { type: 'tool_started', id: 'call-1', name: 'bash', command: 'tinysdd task add --json', args: '{"command":"tinysdd task add --json"}' });
    assert.deepEqual(ended, { type: 'tool_ended', id: 'call-1', name: 'bash', result: 'ok: 3 tasks registered', truncated: false, isError: false, durationMs: 100 });
    assert.ok(types(running.events).includes('reasoning_delta'));
  });

  it('steers a running turn and stops it on abort', async () => {
    const running = await started(options(makeFixture(), 'e'));
    await running.harness.send('slow one', 'prompt');
    await until(() => running.events.some((event) => event.type === 'text_delta'));
    const steered = await running.harness.send('change course', 'steer');
    assert.ok(steered.ok);
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    assert.ok(running.events.some((event) => event.type === 'user_message' && event.text === 'change course'));
    await running.harness.send('slow two', 'prompt');
    await until(() => running.events.filter((event) => event.type === 'text_delta').length > 3);
    const stopped = await running.harness.abort();
    assert.ok(stopped.ok);
    await until(() => running.events.filter((event) => event.type === 'turn_settled').length === 2);
    assert.deepEqual(running.events.filter((event) => event.type === 'turn_settled').at(-1), { type: 'turn_settled', aborted: true });
  });

  it('refuses a plain prompt while a turn runs', async () => {
    const running = await started(options(makeFixture(), 'f'));
    await running.harness.send('slow thing', 'prompt');
    const second = await running.harness.send('again', 'prompt');
    assert.ok(!second.ok);
    assert.equal(second.error.code, 'CONTROLLER_COMMAND_FAILED');
    assert.match(second.error.message, /already streaming/u);
    await running.harness.abort();
  });

  it('cancels an extension dialog and says so', async () => {
    const running = await started(options(makeFixture(), 'g'));
    await running.harness.send('dialog now', 'prompt');
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    assert.ok(running.events.some((event) => event.type === 'notice' && event.message.includes('cancelled')));
    const final = running.events.find((event) => event.type === 'text_final');
    assert.equal(final?.type === 'text_final' ? final.text : '', 'dialog cancelled=true');
  });

  it('turns a failed model call into an error event', async () => {
    const running = await started(options(makeFixture(), 'h'));
    await running.harness.send('make an error', 'prompt');
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    assert.ok(running.events.some((event) => event.type === 'error' && event.message === 'Provider exploded'));
  });

  it('reads the history back through a new process with the same session file', async () => {
    const start = options(makeFixture(), 'i');
    const first = await started(start);
    await first.harness.send('use the tool', 'prompt');
    await until(() => first.events.some((event) => event.type === 'turn_settled'));
    await first.harness.stop();
    const second = await started(start);
    assert.equal(readInvocation(start.sessionFile).resumed, true);
    const history = await second.harness.history();
    assert.ok(history.ok);
    assert.deepEqual(history.value.map((item) => item.kind), ['user', 'reasoning', 'assistant', 'tool', 'assistant']);
  });

  it('reports an unexpected exit and an orderly stop differently', async () => {
    const crashing = await started(options(makeFixture(), 'j'));
    await crashing.harness.send('please exit', 'prompt');
    await until(() => crashing.exits.length === 1);
    const [exit] = crashing.exits;
    assert.ok(exit);
    assert.equal(exit.unexpected, true);
    assert.match(exit.detail, /exit code 3/u);
    assert.equal(crashing.harness.alive, false);
    const gone = await crashing.harness.send('hello', 'prompt');
    assert.ok(!gone.ok);
    assert.equal(gone.error.code, 'CONTROLLER_EXITED');
    const calm = await started(options(makeFixture(), 'k'));
    await calm.harness.stop();
    assert.deepEqual(calm.exits.map((exit) => exit.unexpected), [false]);
  });

  it('kills a process that ignores the orderly stop after the grace period', async () => {
    const running = await started(options(makeFixture(), 'l'));
    await running.harness.send('stubborn mode', 'prompt');
    await until(() => running.events.some((event) => event.type === 'turn_settled'));
    const began = Date.now();
    await running.harness.stop();
    assert.ok(Date.now() - began < 5000);
    assert.match(running.exits[0]?.detail ?? '', /signal SIGKILL/u);
  });

  it('fails clearly when the binary does not exist', async () => {
    const fixture = makeFixture();
    const running = create(options(fixture, 'm', { piBin: join(fixture.root, 'no-such-pi') }));
    const result = await running.harness.start();
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'CONTROLLER_BINARY_NOT_FOUND');
    assert.match(result.error.message, /controller\.piBin/u);
    await running.harness.stop();
  });
});
