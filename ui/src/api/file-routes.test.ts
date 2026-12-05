import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { bearer, errorCode, json, send, sameOrigin, startHarness, type Harness, type Reply } from './harness.js';

function data(reply: Reply): Record<string, unknown> {
  const body = json(reply);
  const value = isRecord(body) ? body['data'] : undefined;
  assert.ok(isRecord(value), reply.text);
  return value;
}

describe('GET /api/projects/:id/files', () => {
  let h: Harness;
  const get = (path: string, headers: Record<string, string> = bearer()): Promise<Reply> => send(h, { path: `/api/projects/alpha/files${path}`, headers });

  before(async () => {
    h = await startHarness({ projects: [{ name: 'alpha' }] });
    const project = h.projectPath('alpha');
    mkdirSync(join(project, 'docs', 'reviews', 'T-1'), { recursive: true });
    writeFileSync(join(project, 'docs', 'reviews', 'T-1', 'round-1.md'), 'r\n');
    writeFileSync(join(project, 'docs', 'reviews', 'T-1', 'round-2.md'), 'r\n');
    writeFileSync(join(project, 'notes.md'), 'n\n');
    const outside = makeTempDir();
    writeFileSync(join(outside, 'leak.md'), 'leak\n');
    symlinkSync(outside, join(project, 'out'));
  });

  after(async () => {
    await h.close();
  });

  it('needs a session', async () => {
    const reply = await get('', {});
    assert.equal(reply.status, 401);
    assert.equal(errorCode(reply), 'UNAUTHENTICATED');
  });

  it('lists the task reports first and names the newest', async () => {
    const reply = await get('?task=T-1&q=.md');
    assert.equal(reply.status, 200);
    const value = data(reply);
    assert.deepEqual(value['files'], ['docs/reviews/T-1/round-2.md', 'docs/reviews/T-1/round-1.md', 'notes.md']);
    assert.equal(value['latestReport'], 'docs/reviews/T-1/round-2.md');
    assert.equal(value['truncated'], false);
  });

  it('filters by the query and never lists what a symlink points at', async () => {
    assert.deepEqual(data(await get('?q=NOTES'))['files'], ['notes.md']);
    assert.deepEqual(data(await get('?q=leak'))['files'], []);
  });

  it('refuses a query with a parent segment and an unknown project', async () => {
    const reply = await get('?q=../x');
    assert.equal(reply.status, 400);
    assert.equal(errorCode(reply), 'INVALID_QUERY');
    const missing = await send(h, { path: '/api/projects/nope/files', headers: bearer() });
    assert.equal(errorCode(missing), 'PROJECT_NOT_FOUND');
  });

  it('is read-only: a POST is refused', async () => {
    const reply = await send(h, { method: 'POST', path: '/api/projects/alpha/files', headers: { ...bearer(), ...sameOrigin(h) }, body: '{}' });
    assert.equal(reply.status, 405);
  });
});
