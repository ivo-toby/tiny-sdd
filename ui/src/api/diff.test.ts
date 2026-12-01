import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { writeDiffRun } from '../diff/fixtures.js';
import { makeTempDir } from '../testing.js';
import { bearer, errorCode, eventually, json, send, startHarness, touchTasks, type Harness, type Reply } from './harness.js';

const FIRST = 'worker-2026-12-01T10-00-00-000Z-aaaa1111';
const SECOND = 'worker-2026-12-01T11-00-00-000Z-bbbb2222';
const OTHER = 'worker-2026-12-01T12-00-00-000Z-cccc3333';

const BASE = { 'src/a.ts': 'one\ntwo\nthree\n', 'README.md': 'readme\n' };
const AFTER_FIRST = { ...BASE, 'src/a.ts': 'one\nTWO\nthree\n' };
const AFTER_SECOND = { ...AFTER_FIRST, 'src/a.ts': 'one\nTWO\nthree\nfour\n' };

function envelope(): string {
  const base = { feature: 'feat-one', allow: ['src/a.ts'], protect: [], dependents: [], dependsOn: [], blockedBy: [] };
  const applied = (runId: string): object => ({ runId, appliedAt: '2026-12-01T10:06:00.000Z', files: 1 });
  const tasks = [
    { id: 'T-001', ...base, brief: 'b.md', status: 'ready', order: 1, applied: applied(FIRST) },
    { id: 'T-002', ...base, brief: 'b.md', status: 'ready', order: 2, applied: applied(SECOND) },
    { id: 'T-003', ...base, brief: 'b.md', status: 'pending_approval', order: 3 },
    { id: 'T-004', ...base, feature: 'feat-two', brief: 'b.md', status: 'ready', order: 4 },
    { id: 'T-005', ...base, brief: 'b.md', status: 'accepted', order: 5, review: { verdict: 'accepted', by: 'ivo', reviewedAt: '2026-12-01T10:07:00.000Z', current: true, appliedFromRun: { runId: OTHER, identical: true } } },
  ];
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks, next: null } });
}

function data(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

function filePaths(value: Record<string, unknown>): unknown[] {
  const set = value['set'];
  const files = isRecord(set) && Array.isArray(set['files']) ? set['files'] : [];
  return files.map((file: unknown) => (isRecord(file) ? file['path'] : null));
}

describe('diff endpoints', () => {
  let h: Harness;
  const base = '/api/projects/alpha';
  const get = (path: string): Promise<Reply> => send(h, { path: `${base}${path}`, headers: bearer() });

  before(async () => {
    const folder = makeTempDir();
    writeFileSync(join(folder, 'next.json'), envelope());
    h = await startHarness({ projects: [{ name: 'alpha' }], next: join(folder, 'next.json') });
    const project = h.projectPath('alpha');
    mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
    writeDiffRun(project, FIRST, { taskId: 'T-001', before: BASE, after: AFTER_FIRST, allowed: ['src/a.ts'] });
    writeDiffRun(project, SECOND, { taskId: 'T-002', before: AFTER_FIRST, after: AFTER_SECOND, baseRun: FIRST, allowed: ['src/a.ts'] });
    writeDiffRun(project, OTHER, { taskId: 'T-005', before: {}, after: { 'src/other.ts': 'o\n' }, allowed: ['src/a.ts'] });
    touchTasks(project, 1);
    await eventually(() => {
      const found = h.hub.get('alpha');
      return found?.available === true && found.state.snapshot().tasks.some((task) => task.applied?.runId === SECOND);
    });
  });
  after(async () => {
    await h.close();
  });

  it('needs the key, on every diff route', async () => {
    for (const path of [`/runs/${FIRST}/diff`, `/runs/${FIRST}/lines?path=src/a.ts`, '/tasks/T-001/diff', '/features/feat-one/diff']) {
      assert.equal((await send(h, { path: `${base}${path}` })).status, 401, path);
    }
  });

  it('refuses another Host header like every other route', async () => {
    const reply = await send(h, { path: `${base}/runs/${FIRST}/diff`, headers: { ...bearer(), host: 'evil.test' } });
    assert.equal(reply.status, 421);
  });

  it('rejects run ids of another shape and a scope it does not know, before any file is read', async () => {
    for (const run of ['..', 'worker-', 'worker-a%2Fb', 'x']) {
      for (const suffix of ['/diff', '/lines?path=a']) {
        const reply = await get(`/runs/${run}${suffix}`);
        assert.deepEqual([reply.status, errorCode(reply)], [400, 'INVALID_RUN_ID'], `${run}${suffix}`);
      }
    }
    const scope = await get(`/runs/${FIRST}/diff?scope=all`);
    assert.deepEqual([scope.status, errorCode(scope)], [400, 'INVALID_QUERY']);
  });

  it('shows a run, and says which run a revision builds on', async () => {
    const first = data(await get(`/runs/${FIRST}/diff`));
    assert.deepEqual([first['runId'], first['scope'], first['baseRunId'], first['source']], [FIRST, 'run', null, 'patch']);
    assert.deepEqual(filePaths(first), ['src/a.ts']);
    const second = data(await get(`/runs/${SECOND}/diff`));
    assert.deepEqual([second['baseRunId'], second['chain']], [FIRST, [FIRST, SECOND]]);
    const whole = data(await get(`/runs/${SECOND}/diff?scope=task`));
    assert.deepEqual([whole['scope'], whole['source']], ['task', 'snapshots']);
  });

  it('answers 404 for a run that does not exist, and calls no worker or task command for any of this', async () => {
    const calls = h.stub.calls().length;
    const ownCalls = (): string[][] => h.stub.calls().slice(calls).filter((call) => ['worker', 'task', 'feature'].includes(call[3] ?? ''));
    const missing = await get('/runs/worker-2026-12-01T20-00-00-000Z-00000000/diff');
    assert.deepEqual([missing.status, errorCode(missing)], [404, 'RUN_NOT_FOUND']);
    await get(`/runs/${SECOND}/diff?scope=task`);
    assert.deepEqual(ownCalls(), []);
    assert.equal((await send(h, { path: `/api/projects/nope/runs/${FIRST}/diff`, headers: bearer() })).status, 404);
  });

  it('shows the task through its applied run, whole task by default, and its own run on request', async () => {
    const whole = data(await get('/tasks/T-002/diff'));
    assert.deepEqual([whole['runId'], whole['scope']], [SECOND, 'task']);
    const own = data(await get('/tasks/T-002/diff?scope=run'));
    assert.deepEqual([own['runId'], own['scope'], own['source']], [SECOND, 'run', 'patch']);
    const accepted = data(await get('/tasks/T-005/diff'));
    assert.equal(accepted['runId'], OTHER);
  });

  it('answers 404 for an unknown task and for a task with no applied or accepted run', async () => {
    assert.deepEqual([(await get('/tasks/nope/diff')).status, errorCode(await get('/tasks/nope/diff'))], [404, 'TASK_NOT_FOUND']);
    const none = await get('/tasks/T-003/diff');
    assert.deepEqual([none.status, errorCode(none)], [404, 'RUN_NOT_FOUND']);
  });

  it('groups a feature by task, lists tasks without a run as skipped, and names paths several tasks changed', async () => {
    const feature = data(await get('/features/feat-one/diff'));
    const groups = Array.isArray(feature['groups']) ? feature['groups'] : [];
    assert.deepEqual(groups.map((group: unknown) => (isRecord(group) ? group['taskId'] : null)), ['T-001', 'T-002', 'T-005']);
    assert.deepEqual(feature['skipped'], [{ taskId: 'T-003', reason: 'No applied or accepted run yet.' }]);
    assert.deepEqual(feature['overlaps'], ['src/a.ts']);
    assert.deepEqual([feature['added'], feature['removed'], feature['fileCount']], [4, 2, 3]);
    const nothing = data(await get('/features/feat-two/diff'));
    assert.deepEqual([nothing['groups'], nothing['fileCount']], [[], 0]);
    const unknown = await get('/features/nope/diff');
    assert.deepEqual([unknown.status, errorCode(unknown)], [404, 'NOT_FOUND']);
  });

  it('reads lines of a changed file and refuses everything else', async () => {
    const lines = data(await get(`/runs/${SECOND}/lines?path=src/a.ts&from=2&count=2`));
    assert.deepEqual([lines['lines'], lines['eof']], [['TWO', 'three'], false]);
    const refused = await get(`/runs/${SECOND}/lines?path=README.md`);
    assert.deepEqual([refused.status, errorCode(refused)], [404, 'FILE_OUTSIDE_PROJECT']);
    for (const query of ['', '?path=src/a.ts&from=0', '?path=src/a.ts&from=x', '?path=src/a.ts&count=0', '?path=src/a.ts&count=-1']) {
      const reply = await get(`/runs/${SECOND}/lines${query}`);
      assert.deepEqual([reply.status, errorCode(reply)], [400, 'INVALID_QUERY'], query);
    }
  });
});
