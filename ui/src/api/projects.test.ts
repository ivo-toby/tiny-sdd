import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { bearer, errorCode, json, send, startHarness, type Harness, type Reply } from './harness.js';

function task(id: string, files: Record<string, string>): object {
  return {
    id,
    feature: 'feat-one',
    brief: 'brief.md',
    dependsOn: [],
    allow: ['src/a.ts'],
    status: 'ready',
    blockedBy: [],
    order: 1,
    dependents: [],
    ...files,
  };
}

function writeTasksFixture(): string {
  const dir = makeTempDir();
  const tasks = [
    task('alpha', { brief: 'briefs/alpha.md', context: 'briefs/alpha.context.json', checks: 'briefs/alpha.checks.json' }),
    task('plain', { brief: 'briefs/alpha.md' }),
    task('linked', { brief: 'link/secret.md' }),
    task('dotdot', { brief: '../outside/secret.md' }),
    task('absolute', { brief: join(dir, 'outside', 'secret.md') }),
    task('big', { brief: 'briefs/big.md' }),
    task('folder', { brief: 'briefs' }),
    task('gone', { brief: 'briefs/gone.md' }),
  ];
  const file = join(dir, 'next-files.json');
  writeFileSync(file, JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks, next: null } }));
  return file;
}

function fill(project: string, outside: string): void {
  mkdirSync(join(project, 'briefs'), { recursive: true });
  writeFileSync(join(project, 'briefs', 'alpha.md'), '# Alpha brief\n');
  writeFileSync(join(project, 'briefs', 'alpha.context.json'), '{"facts":[]}');
  writeFileSync(join(project, 'briefs', 'alpha.checks.json'), '{"checks":[]}');
  writeFileSync(join(project, 'briefs', 'big.md'), 'b'.repeat(300_000));
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'secret.md'), 'TOP SECRET');
  symlinkSync(outside, join(project, 'link'));
}

function data(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value));
  return value;
}

describe('project endpoints', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ projects: [{ name: 'alpha' }, { name: 'bare', initialised: false }], next: writeTasksFixture() });
    fill(h.projectPath('alpha'), join(h.root, 'outside'));
  });
  after(async () => {
    await h.close();
  });

  const get = (path: string): Promise<Reply> => send(h, { path, headers: bearer() });

  it('lists projects with availability, the reason, counts per status and refreshedAt', async () => {
    const list = data(await get('/api/projects'))['projects'];
    assert.ok(Array.isArray(list));
    const items: unknown[] = list;
    const [alpha, bare] = items;
    assert.ok(isRecord(alpha) && isRecord(bare));
    assert.equal(alpha['id'], 'alpha');
    assert.equal(alpha['available'], true);
    assert.deepEqual(alpha['counts'], { ready: 8 });
    assert.equal(typeof alpha['refreshedAt'], 'string');
    assert.equal(bare['available'], false);
    assert.ok(isRecord(bare['reason']));
    assert.equal(bare['reason']['code'], 'PROJECT_NOT_INITIALISED');
    assert.equal(bare['refreshedAt'], null);
  });

  it('returns the snapshot of one project', async () => {
    const snapshot = data(await get('/api/projects/alpha'));
    for (const key of ['tasks', 'next', 'launches', 'usage', 'features', 'refreshedAt', 'lastError', 'eventId']) {
      assert.ok(key in snapshot, key);
    }
    assert.ok(Array.isArray(snapshot['tasks']) && snapshot['tasks'].length === 8);
    assert.ok(Array.isArray(snapshot['launches']) && snapshot['launches'].length === 1);
  });

  it('answers 404 for an unknown project and task, and 409 for an unavailable project', async () => {
    const unknown = await get('/api/projects/nope');
    assert.equal(unknown.status, 404);
    assert.equal(errorCode(unknown), 'PROJECT_NOT_FOUND');
    assert.equal(errorCode(await get('/api/projects/alpha/tasks/nope')), 'TASK_NOT_FOUND');
    const bare = await get('/api/projects/bare');
    assert.equal(bare.status, 409);
    assert.equal(errorCode(bare), 'PROJECT_UNAVAILABLE');
    assert.equal((await get('/api/projects/bare/events')).status, 409);
  });

  it('returns a task with the text of the brief, the context manifest and the checks manifest', async () => {
    const view = data(await get('/api/projects/alpha/tasks/alpha'));
    assert.deepEqual(view['files'], {
      brief: { path: 'briefs/alpha.md', text: '# Alpha brief\n', truncated: false },
      context: { path: 'briefs/alpha.context.json', text: '{"facts":[]}', truncated: false },
      checks: { path: 'briefs/alpha.checks.json', text: '{"checks":[]}', truncated: false },
    });
    assert.ok(isRecord(view['task']) && view['task']['id'] === 'alpha');
    const plain = data(await get('/api/projects/alpha/tasks/plain'));
    assert.ok(isRecord(plain['files']) && plain['files']['context'] === null && plain['files']['checks'] === null);
  });

  it('limits a file to 256 KiB and says so', async () => {
    const files = data(await get('/api/projects/alpha/tasks/big'))['files'];
    assert.ok(isRecord(files) && isRecord(files['brief']));
    assert.equal(files['brief']['truncated'], true);
    assert.equal(typeof files['brief']['text'] === 'string' ? files['brief']['text'].length : 0, 262_144);
  });

  it('refuses a path that leaves the project: through a symlink, with .., absolute, or not a regular file', async () => {
    for (const id of ['linked', 'dotdot', 'absolute', 'folder']) {
      const reply = await get(`/api/projects/alpha/tasks/${id}`);
      assert.equal(reply.status, 404, id);
      assert.equal(errorCode(reply), 'FILE_OUTSIDE_PROJECT', id);
      assert.equal(reply.text.includes('TOP SECRET'), false, id);
    }
  });

  it('reports a named file that does not exist inside the task view', async () => {
    const files = data(await get('/api/projects/alpha/tasks/gone'))['files'];
    assert.ok(isRecord(files) && isRecord(files['brief']) && isRecord(files['brief']['error']));
    assert.equal(files['brief']['error']['code'], 'FILE_NOT_FOUND');
  });

  it('has no generic file endpoint', async () => {
    assert.equal((await get('/api/files?path=/etc/passwd')).status, 404);
    assert.equal((await get('/api/projects/alpha/files/briefs/alpha.md')).status, 404);
  });
});
