// The fixtures the parser tests and the stub CLI replay: the recorded ones must be what the real CLI prints now, and
// the ones written by hand (state the CLI cannot be driven into without a model) must have the shape of real output.
import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { USAGE_PHASES } from './usage-client.js';
import { mergeShapes, problems } from './contract-shape.js';
import { contractClient, isolateMachine, makeEmptyProject, setupCli, valueOf } from './contract-rig.js';
import { addTaskProject, FEATURE, makeTaskProject, RUN_PASSING, TASK } from './contract-run.js';
import { committed, FIXTURE_DIRECTORY, recordAll, type Recording } from './record-fixtures.js';
import { FIXTURE_LAUNCH_ID, FIXTURE_PROJECT, fixtureData } from './stub-binary.js';

const client = contractClient();
const OPERATOR = 'contract-operator';
/** `futureField` is in handmade-next-accepted on purpose: it proves the parser keeps what a newer CLI adds. */
const ON_PURPOSE = new Set(['futureField']);

function dataOf(args: readonly string[], repo: string): Promise<unknown> {
  return client.run(repo, args).then(valueOf);
}

function fixtureFile(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURE_DIRECTORY, name), 'utf8'));
}

function subcommands(help: unknown): string[] {
  const text = isRecord(help) && isRecord(help['data']) ? String(help['data']['help']) : '';
  return text.split('\n').flatMap((line) => /^ {2}([a-z-]+)\s{2,}\S/u.exec(line)?.[1] ?? []);
}

function flags(help: unknown): string[] {
  const text = isRecord(help) && isRecord(help['data']) ? String(help['data']['help']) : '';
  return text.split('\n').flatMap((line) => /^ {2}(--[a-z-]+)(?:\s|$)/u.exec(line)?.[1] ?? []);
}

describe('contract: the shape check itself', () => {
  it('reports a missing key, a changed type and an element it cannot compare', () => {
    const real = { a: 1, list: [{ x: 'text' }], nested: { y: true } };
    assert.deepEqual(problems({ a: 2, list: [{ x: 'other' }], nested: { y: false } }, real, 'data'), []);
    assert.deepEqual(problems({ b: 1 }, real, 'data'), ['data.b: the real output has no such key']);
    assert.deepEqual(problems({ a: 'one' }, real, 'data'), ['data.a: the fixture has string, the real output number']);
    assert.deepEqual(problems({ list: [{ z: 1 }] }, real, 'data'), ['data.list[0].z: the real output has no such key']);
    assert.deepEqual(problems({ list: [1] }, { list: [] }, 'data'), ['data.list: the real output has no element to compare with']);
    assert.deepEqual(mergeShapes([{ a: null, b: 1 }, { a: 'x' }]), { a: 'x', b: 1 });
  });
});

describe('contract: recorded fixtures are what the real CLI prints', () => {
  let recording: Recording = new Map();

  before(async () => {
    recording = await recordAll();
  });

  it('records every fixture that the machine can record, identically to the committed file', () => {
    assert.ok(recording.size >= 7, [...recording.keys()].join(', '));
    for (const [name, text] of recording) {
      assert.equal(committed(name), text, `${name} differs from the real CLI: run npm run build && npm run record-fixtures in ui/`);
    }
  });

  it('the committed verification fixtures parse as the daemon reads them', () => {
    const failed = fixtureFile('verify-failed.json');
    assert.ok(isRecord(failed) && isRecord(failed['error']) && failed['error']['code'] === 'VERIFY_CHECKS_FAILED');
    assert.ok(isRecord(fixtureFile('verify-passed.json')));
  });
});

describe('contract: handmade fixtures have the shape of real output', () => {
  before(isolateMachine);

  it('handmade-models: every key of every profile exists in `models`', async () => {
    const real = await dataOf(['models'], makeEmptyProject());
    assert.deepEqual(problems(fixtureData('handmade-models.json'), real, 'data', new Set(['conflict'])), []);
  });

  it('handmade-next-accepted: a real project with an accepted, a depending and a closed task has all its keys', async () => {
    const repo = makeTaskProject();
    valueOf(await client.applyRun(repo, { taskId: TASK, runId: RUN_PASSING, by: OPERATOR }));
    valueOf(await client.reviewTask(repo, { taskId: TASK, verdict: 'accepted', evidence: 'docs/brief.md', by: OPERATOR }));
    setupCli(repo, 'task', 'add', '--id=two', '--brief=docs/brief.md', '--allow=src/two.mjs', `--feature=${FEATURE}`, `--depends-on=${TASK}`, '--worker=coder', '--worker-reason=a small slice', '--protect=docs/brief.md');
    setupCli(repo, 'task', 'add', '--id=old', '--brief=docs/brief.md', '--allow=src/old.mjs');
    setupCli(repo, 'task', 'supersede', '--id=old', '--with=two', `--by=${OPERATOR}`, '--reason=replaced');
    const real = await dataOf(['next'], repo);
    assert.deepEqual(problems(fixtureData('handmade-next-accepted.json'), real, 'data', ON_PURPOSE), []);
  });

  it('handmade-usage-report-accepted: `usage report` has every key, the accepted state aside', async () => {
    const repo = addTaskProject();
    for (const phase of USAGE_PHASES) {
      valueOf(await client.usageRecord(repo, { feature: FEATURE, phase, model: 'frontier-x', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 16, reasoning: 1 }));
    }
    const full = await dataOf(['usage', 'report', `--feature=${FEATURE}`], repo);
    const empty = await dataOf(['usage', 'report', `--feature=${FEATURE}`], addTaskProject());
    const real = mergeShapes([full, empty]);
    // alpha and beta are the task ids the fixture chose: they are keys of a map, not keys of the format.
    assert.deepEqual(problems(fixtureData('handmade-usage-report-accepted.json'), real, 'data', new Set(['alpha', 'beta'])), []);
  });

  it('handmade-worker-start: the launch it prints has the id and the request keys `worker status` prints', async () => {
    const repo = makeEmptyProject();
    cpSync(join(FIXTURE_PROJECT, 'launches'), join(repo, '.tinysdd', 'launches'), { recursive: true });
    const status = await dataOf(['worker', 'status', `--id=${FIXTURE_LAUNCH_ID}`], repo);
    const request = isRecord(status) ? status['request'] : undefined;
    const started = fixtureData('handmade-worker-start.json');
    assert.ok(isRecord(started) && isRecord(request));
    // `preflight`, `statusCommand` and `warnings` of `worker start` cannot be recorded without a model: a gap listed in CONTRACT.md.
    assert.deepEqual(problems({ id: started['id'], taskId: started['taskId'], worker: started['worker'], pid: started['pid'] }, request, 'request'), []);
    assert.equal(started['statusCommand'], `tinysdd worker status --id ${String(started['id'])}`);
    assert.match(String(started['id']), /^launch-[0-9a-f-]{36}$/u);
  });

  it('the old help fixtures list only subcommands and flags the CLI still has', () => {
    for (const [old, current] of [['handmade-worker-help-old.json', 'worker-help-new.json'], ['handmade-worker-set-help-old.json', 'worker-set-help-new.json']] as const) {
      const [before, after] = [fixtureFile(old), fixtureFile(current)];
      assert.deepEqual(problems(before, after, 'help'), []);
      const pick = old.includes('set') ? flags : subcommands;
      assert.deepEqual(pick(before).filter((name) => !pick(after).includes(name)), [], old);
    }
  });
});
