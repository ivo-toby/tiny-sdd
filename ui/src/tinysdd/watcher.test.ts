import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { makeFixtureProject } from './stub-binary.js';
import { createProjectWatcher, type DirectoryHandle, type ProjectWatcher, type WatchEvent, type WatchFn } from './watcher.js';

const DEBOUNCE = 40;
const QUIET = 300;
const open: ProjectWatcher[] = [];

afterEach(() => {
  for (const watcher of open.splice(0)) {
    watcher.close();
  }
});

async function watching(project: string, options: { rescanMs?: number; watchFn?: WatchFn } = {}): Promise<{ events: WatchEvent[]; watcher: ProjectWatcher }> {
  const watcher = await createProjectWatcher(project, { debounceMs: DEBOUNCE, rescanMs: 60_000, ...options });
  open.push(watcher);
  const events: WatchEvent[] = [];
  watcher.subscribe((event) => events.push(event));
  return { events, watcher };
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
const runs = (project: string, ...parts: string[]): string => join(project, '.tinysdd', 'runs', ...parts);

describe('project watcher', () => {
  it('turns several writes of controller.json into exactly one debounced tasks-changed', async () => {
    const project = makeFixtureProject();
    const { events } = await watching(project);
    for (let n = 0; n < 4; n += 1) {
      appendFileSync(runs(project, 'controller.json'), ' ');
    }
    await until(() => events.length > 0, 'tasks-changed');
    await quiet();
    assert.deepEqual(events, [{ type: 'tasks-changed' }]);
  });

  it('maps each ledger to its event', async () => {
    const project = makeFixtureProject();
    const { events } = await watching(project);
    appendFileSync(runs(project, 'usage.jsonl'), '{}\n');
    await until(() => events.some((event) => event.type === 'usage-changed'), 'usage-changed');
    writeFileSync(runs(project, 'phases.jsonl'), '{}\n');
    await until(() => events.some((event) => event.type === 'phases-changed'), 'phases-changed');
    mkdirSync(runs(project, 'decisions'));
    writeFileSync(runs(project, 'decisions', 'alpha.jsonl'), '{}\n');
    await until(() => events.some((event) => event.type === 'tasks-changed'), 'tasks-changed from decisions');
    mkdirSync(runs(project, 'slice-test-review'));
    writeFileSync(runs(project, 'slice-test-review', 'events.jsonl'), '{}\n');
    await until(() => events.filter((event) => event.type === 'tasks-changed').length === 2, 'tasks-changed from slice-test-review');
    await quiet();
    assert.deepEqual(events.map((event) => event.type), ['usage-changed', 'phases-changed', 'tasks-changed', 'tasks-changed']);
  });

  it('reports a launch that appears and a worker run that finishes', async () => {
    const project = makeFixtureProject();
    const { events } = await watching(project);
    const launch = join(project, '.tinysdd', 'launches', 'launch-44444444-4444-4444-4444-444444444444');
    mkdirSync(launch);
    writeFileSync(join(launch, 'request.json'), '{}');
    await until(() => events.length > 0, 'launch-changed');
    mkdirSync(runs(project, 'worker-2026-12-01T10-00-05-000Z-abcd1234'));
    await quiet();
    writeFileSync(runs(project, 'worker-2026-12-01T10-00-05-000Z-abcd1234', 'runtime.json'), '{}');
    await until(() => events.length > 1, 'run-started');
    await quiet();
    writeFileSync(runs(project, 'worker-2026-12-01T10-00-05-000Z-abcd1234', 'result.json'), '{}');
    await until(() => events.length > 2, 'run-finished');
    writeFileSync(join(launch, 'result.json'), '{}');
    await until(() => events.length > 3, 'launch-changed after the result');
    await quiet();
    assert.deepEqual(events, [
      { type: 'launch-changed', launchId: 'launch-44444444-4444-4444-4444-444444444444' },
      { type: 'run-started', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234' },
      { type: 'run-finished', runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234' },
      { type: 'launch-changed', launchId: 'launch-44444444-4444-4444-4444-444444444444' },
    ]);
  });

  it('picks up directories that do not exist yet, down from a project without .tinysdd', async () => {
    const project = makeTempDir();
    const { events } = await watching(project);
    mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
    writeFileSync(runs(project, 'controller.json'), '{}');
    await until(() => events.length > 0, 'tasks-changed after .tinysdd/runs appeared');
    mkdirSync(join(project, '.tinysdd', 'launches'));
    await quiet();
    mkdirSync(join(project, '.tinysdd', 'launches', 'launch-55555555-5555-5555-5555-555555555555'));
    writeFileSync(join(project, '.tinysdd', 'launches', 'launch-55555555-5555-5555-5555-555555555555', 'request.json'), '{}');
    await until(() => events.length > 1, 'launch-changed in a launches directory created later');
    assert.deepEqual(events.map((event) => event.type), ['tasks-changed', 'launch-changed']);
  });

  it('does not react to the lock directories the CLI creates while it reads', async () => {
    const project = makeFixtureProject();
    const { events } = await watching(project);
    mkdirSync(runs(project, 'controller.lock'));
    writeFileSync(runs(project, 'controller.lock', 'owner.json'), '{}');
    rmSync(runs(project, 'controller.lock'), { recursive: true });
    await quiet();
    assert.deepEqual(events, []);
  });

  it('finds changes by rescanning alone when fs.watch reports nothing', async () => {
    const project = makeFixtureProject();
    const silent: WatchFn = () => ({ close: () => undefined, on: () => undefined });
    const { events } = await watching(project, { rescanMs: 50, watchFn: silent });
    appendFileSync(runs(project, 'usage.jsonl'), '{}\n');
    await until(() => events.length > 0, 'usage-changed from the rescan');
    await quiet();
    assert.deepEqual(events, [{ type: 'usage-changed' }]);
  });

  it('scanNow reports a change immediately', async () => {
    const project = makeFixtureProject();
    const { events, watcher } = await watching(project, { watchFn: () => ({ close: () => undefined, on: () => undefined }) });
    appendFileSync(runs(project, 'controller.json'), ' ');
    await watcher.scanNow();
    assert.deepEqual(events, [{ type: 'tasks-changed' }]);
  });

  it('close releases every fs.watch handle, stops the timers and ignores later changes', async () => {
    const project = makeFixtureProject();
    const handles: { path: string; closed: boolean }[] = [];
    const counting: WatchFn = (path): DirectoryHandle => {
      const handle = { path, closed: false };
      handles.push(handle);
      return { close: () => { handle.closed = true; }, on: () => undefined };
    };
    const { events, watcher } = await watching(project, { rescanMs: 30, watchFn: counting });
    assert.ok(handles.length >= 3, 'at least .tinysdd, runs and launches are watched');
    watcher.close();
    watcher.close();
    assert.deepEqual(handles.filter((handle) => !handle.closed), []);
    appendFileSync(runs(project, 'controller.json'), ' ');
    await quiet();
    assert.deepEqual(events, []);
    assert.equal(handles.length, new Set(handles.map((handle) => handle.path)).size, 'no directory was watched twice');
  });
});
