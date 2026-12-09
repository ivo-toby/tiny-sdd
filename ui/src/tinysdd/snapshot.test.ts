import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { createTinysddClient } from './client.js';
import { createProjectState, type ProjectState, type SnapshotPart } from './snapshot.js';
import { createStub, makeFixtureProject, type Stub } from './stub-binary.js';
import { createProjectWatcher, type ProjectWatcher } from './watcher.js';

const QUIET = 300;
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

interface Setup {
  readonly project: string;
  readonly stub: Stub;
  readonly watcher: ProjectWatcher;
  readonly state: ProjectState;
  readonly changes: (readonly SnapshotPart[])[];
}

async function setup(project: string = makeFixtureProject(), prepare: (stub: Stub) => void = () => undefined): Promise<Setup> {
  const stub = createStub();
  prepare(stub);
  const client = createTinysddClient({ binary: stub.path, timeoutMs: 10_000, lockedBackoffMs: 1 });
  const watcher = await createProjectWatcher(project, { debounceMs: 40, rescanMs: 60_000 });
  const state = await createProjectState(project, client, watcher);
  const changes: (readonly SnapshotPart[])[] = [];
  state.subscribe((parts) => changes.push(parts));
  cleanups.push(() => {
    state.close();
    watcher.close();
  });
  return { project, stub, watcher, state, changes };
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, QUIET));
const count = (stub: Stub, command: string): number => stub.calls().filter((call) => call[3] === command).length;

describe('project state', () => {
  it('starts with tasks, the next action, launches and usage of the recorded project', async () => {
    const { state } = await setup();
    const snapshot = state.snapshot();
    assert.deepEqual(snapshot.tasks.map((task) => task.id), ['alpha', 'beta']);
    assert.deepEqual(snapshot.next, { action: 'ready', taskId: 'alpha' });
    assert.deepEqual(snapshot.launches.map((launch) => launch.state), ['finished']);
    assert.equal(snapshot.usage['feat-one']?.frontier.knownSubtotals['input'], 100);
    assert.deepEqual(snapshot.features, { 'feat-one': { accepted: false, stale: true, eligible: false } }, 'the acceptance state comes from the same report');
    assert.deepEqual(snapshot.workers, { qwen: { provider: 'local', model: 'qwen3-coder-30b', isDefault: true }, glm: { provider: 'zai', model: 'glm-4.6' } });
    assert.equal(snapshot.lastError, null);
    assert.match(snapshot.refreshedAt ?? '', /^\d{4}-/);
  });

  it('gives an empty snapshot and no error for a project without .tinysdd/runs, without calling the CLI', async () => {
    for (const project of [makeTempDir(), (() => { const dir = makeTempDir(); mkdirSync(join(dir, '.tinysdd')); return dir; })()]) {
      const { state, stub } = await setup(project);
      const snapshot = state.snapshot();
      assert.deepEqual([snapshot.tasks, snapshot.next, snapshot.launches, snapshot.usage, snapshot.features, snapshot.lastError], [[], null, [], {}, {}, null]);
      assert.notEqual(snapshot.refreshedAt, null);
      assert.deepEqual(stub.calls(), []);
    }
  });

  it('changes a file and sees exactly one event and a refreshed snapshot', async () => {
    const { state, stub, project, changes } = await setup();
    stub.set({ replay: { next: 'handmade-next-accepted.json' } });
    for (let n = 0; n < 3; n += 1) {
      appendFileSync(join(project, '.tinysdd', 'runs', 'controller.json'), ' ');
    }
    await until(() => changes.length > 0, 'a snapshot change');
    await quiet();
    assert.deepEqual(changes, [['tasks', 'next']]);
    assert.deepEqual(state.snapshot().tasks.map((task) => task.status), ['accepted', 'ready', 'superseded']);
    assert.deepEqual(state.snapshot().next, { action: 'ready', taskId: 'beta' });
    assert.equal(count(stub, 'next'), 2, 'the start and the one refresh');
    assert.equal(count(stub, 'usage'), 2, 'usage is read again after the tasks changed');
  });

  it('titles the tasks from their briefs and reads config show once while the config files stay', async () => {
    const project = makeFixtureProject();
    writeFileSync(join(project, 'brief-a.md'), 'text\n# Slice the list\n');
    const { state, stub, changes } = await setup(project);
    assert.deepEqual(state.snapshot().tasks.map((task) => task.title), ['Slice the list', null]);
    writeFileSync(join(project, 'brief-a.md'), '# Renamed\n');
    writeFileSync(join(project, '.tinysdd', 'runs', 'controller.json'), '{}');
    await until(() => changes.some((parts) => parts.includes('tasks')), 'a tasks change');
    assert.equal(state.snapshot().tasks[0]?.title, 'Renamed');
    assert.equal(count(stub, 'config'), 1);
  });

  it('refreshes only the launches on a launch change, without calling the CLI', async () => {
    const { state, stub, project, changes } = await setup();
    const id = 'launch-66666666-6666-6666-6666-666666666666';
    const directory = join(project, '.tinysdd', 'launches', id);
    mkdirSync(directory);
    writeFileSync(join(directory, 'request.json'), JSON.stringify({ id, taskId: 'beta', worker: 'qwen', requestedAt: '2026-12-01T12:00:00.000Z', pid: process.pid, status: 'running' }));
    await until(() => changes.length > 0, 'a launches change');
    await quiet();
    assert.deepEqual(changes, [['launches']]);
    assert.deepEqual(state.snapshot().launches.map((launch) => [launch.id, launch.state]), [[
      'launch-11111111-1111-1111-1111-111111111111', 'finished'], [id, 'running']]);
    assert.equal(stub.calls().length, 3, 'next, usage report and config show at start, nothing more');
  });

  it('reads usage again when the usage ledger changes, and only usage', async () => {
    const { stub, project } = await setup();
    const before = stub.calls().length;
    appendFileSync(join(project, '.tinysdd', 'runs', 'usage.jsonl'), '{}\n');
    await until(() => stub.calls().length > before, 'a usage report call');
    await quiet();
    assert.deepEqual(stub.calls().slice(before).map((call) => call.slice(3, 5)), [['usage', 'report']]);
  });

  it('lists a feature that only the ledger names, a feature whose product steps used models before it has a task (#273)', async () => {
    const { state, stub, project } = await setup();
    assert.equal(state.snapshot().usage['solo'], undefined);
    const before = stub.calls().length;
    appendFileSync(join(project, '.tinysdd', 'runs', 'usage.jsonl'), `${JSON.stringify({ type: 'usage', phase: 'specify', model: 'm/x', feature: 'solo', input: 1, output: 1 })}\nnot json\n`);
    await until(() => state.snapshot().usage['solo'] !== undefined, 'the usage of the ledger-only feature');
    const asked = stub.calls().slice(before).filter((call) => call[3] === 'usage').map((call) => call.join(' '));
    assert.ok(asked.some((call) => call.includes('--feature solo')), asked.join('\n'));
  });

  it('reports a feature that got accepted as a change of the usage part', async () => {
    const { state, stub, project, changes } = await setup();
    stub.set({ replay: { 'usage report': 'handmade-usage-report-accepted.json' } });
    appendFileSync(join(project, '.tinysdd', 'runs', 'usage.jsonl'), '{}\n');
    await until(() => changes.length > 0, 'a usage change');
    await quiet();
    assert.deepEqual(changes, [['usage']]);
    assert.deepEqual(state.snapshot().features['feat-one'], { accepted: true, stale: false, eligible: true });
  });

  it('never runs two calls of the same command at once, and shares one follow-up', async () => {
    const { state, stub } = await setup(undefined, (made) => {
      made.set({ delayMs: 150 });
    });
    const before = count(stub, 'next');
    await Promise.all([state.refresh(), state.refresh(), state.refresh()]);
    assert.equal(stub.maxConcurrent('next'), 1);
    assert.equal(stub.maxConcurrent('usage report'), 1);
    assert.equal(count(stub, 'next') - before, 2, 'three overlapping refreshes become a run and one follow-up');
  });

  it('keeps the last good data and reports the error, then clears it when the next refresh works', async () => {
    const { state, stub } = await setup();
    stub.set({ mode: 'error', errorCode: 'STATE_MALFORMED' });
    await state.refresh();
    const failed = state.snapshot();
    assert.deepEqual(failed.tasks.map((task) => task.id), ['alpha', 'beta']);
    assert.equal(failed.lastError?.part, 'usage', 'the tasks and then the usage refresh failed; the last failure is kept');
    assert.equal(failed.features['feat-one']?.accepted, false, 'the acceptance state of the last good report is kept');
    assert.equal(failed.lastError.failure.cli?.code, 'STATE_MALFORMED');
    stub.set({ mode: 'replay' });
    await state.refresh();
    assert.equal(state.snapshot().lastError, null);
  });

  it('reports LOCKED as the last error once the retries are used up', async () => {
    const { state, stub } = await setup(undefined, (made) => {
      made.set({ mode: 'locked', lockedTimes: 100 });
    });
    const snapshot = state.snapshot();
    assert.deepEqual(snapshot.tasks, []);
    assert.equal(snapshot.lastError?.failure.cli?.code, 'LOCKED');
    assert.equal(count(stub, 'next'), 6);
  });

  it('stops after close: no event and no CLI call', async () => {
    const { state, stub, watcher, project, changes } = await setup();
    state.close();
    const before = stub.calls().length;
    appendFileSync(join(project, '.tinysdd', 'runs', 'controller.json'), ' ');
    await watcher.scanNow();
    await quiet();
    assert.equal(stub.calls().length, before);
    assert.deepEqual(changes, []);
  });
});
