import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { readLaunches } from './launches.js';
import type { Launch } from './types.js';
import { FIXTURE_LAUNCH_ID, makeFixtureProject } from './stub-binary.js';

const DEAD_PID = 2 ** 22 + 12345;

/** Hand-made, from what `worker start` writes: request.json (and later result.json, stop.json). */
function writeLaunch(project: string, id: string, files: Record<string, unknown>): void {
  const directory = join(project, '.tinysdd', 'launches', id);
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(directory, name), JSON.stringify(content));
  }
}

function request(id: string, extra: Record<string, unknown>): Record<string, unknown> {
  return { schemaVersion: 1, id, taskId: 'alpha', worker: 'qwen', workerSource: 'default', requestedAt: '2026-12-01T11:00:00.000Z', status: 'running', ...extra };
}

async function launchesOf(project: string): Promise<Launch[]> {
  const result = await readLaunches(project);
  if (!result.ok) {
    assert.fail(result.error.message);
  }
  return result.value;
}

describe('readLaunches', () => {
  it('is empty when the project has no launches directory or no .tinysdd at all', async () => {
    assert.deepEqual(await launchesOf(makeTempDir()), []);
    assert.equal((await launchesOf(makeFixtureProject())).length, 1);
  });

  it('reads the finished launch of the fixture with run, outcome and the result mtime as finish time', async () => {
    const [launch] = await launchesOf(makeFixtureProject());
    assert.ok(launch !== undefined);
    assert.equal(launch.id, FIXTURE_LAUNCH_ID);
    assert.deepEqual(
      [launch.task, launch.worker, launch.state, launch.startedAt, launch.runId, launch.outcome, launch.pid],
      ['alpha', 'qwen', 'finished', '2026-12-01T10:00:00.000Z', 'worker-2026-12-01T10-00-05-000Z-abcd1234', 'completed', 2147483646],
    );
    assert.match(launch.finishedAt ?? '', /^\d{4}-\d\d-\d\dT/);
  });

  it('derives running, stopping, interrupted and starting like worker status, oldest first', async () => {
    const project = makeTempDir();
    const id = (n: number): string => `launch-${String(n).repeat(8)}-0000-0000-0000-${String(n).repeat(12)}`;
    writeLaunch(project, id(4), { 'request.json': request(id(4), { pid: process.pid, requestedAt: '2026-12-01T11:04:00.000Z' }) });
    writeLaunch(project, id(3), {
      'request.json': request(id(3), { pid: process.pid, requestedAt: '2026-12-01T11:03:00.000Z' }),
      'stop.json': { schemaVersion: 1, id: id(3), requestedAt: '2026-12-01T11:03:30.000Z' },
    });
    writeLaunch(project, id(2), { 'request.json': request(id(2), { pid: DEAD_PID, requestedAt: '2026-12-01T11:02:00.000Z' }) });
    writeLaunch(project, id(1), { 'request.json': { ...request(id(1), { requestedAt: '2026-12-01T11:01:00.000Z' }), status: 'starting' } });
    const launches = await launchesOf(project);
    assert.deepEqual(launches.map((launch) => launch.state), ['starting', 'interrupted', 'stopping', 'running']);
    assert.equal(launches[2]?.stopRequestedAt, '2026-12-01T11:03:30.000Z');
    assert.equal(launches[0]?.pid, null);
  });

  it('skips a directory without a readable request and anything that is not a launch directory', async () => {
    const project = makeTempDir();
    mkdirSync(join(project, '.tinysdd', 'launches', 'launch-22222222-2222-2222-2222-222222222222'), { recursive: true });
    mkdirSync(join(project, '.tinysdd', 'launches', 'scratch'), { recursive: true });
    writeFileSync(join(project, '.tinysdd', 'launches', 'notes.txt'), 'x');
    assert.deepEqual(await launchesOf(project), []);
  });

  it('keeps a failed launcher result: no run, the error code', async () => {
    const project = makeTempDir();
    const id = 'launch-33333333-3333-3333-3333-333333333333';
    writeLaunch(project, id, { 'request.json': request(id, { pid: DEAD_PID }), 'result.json': { ok: false, error: { code: 'WORKER_NOT_SELECTED', message: 'no worker selected' } } });
    const [launch] = await launchesOf(project);
    assert.deepEqual([launch?.state, launch?.runId, launch?.outcome, launch?.errorCode], ['finished', null, null, 'WORKER_NOT_SELECTED']);
  });
});
