import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bearer, eventually, json, makeApiProject, openStream, send, startHarness, type Harness } from '../api/harness.js';
import { isRecord } from '../result.js';
import { FIXTURE_PROJECT } from '../tinysdd/stub-binary.js';
import { addProject, removeProject } from './registry.js';

function idOf(item: unknown): string[] {
  return isRecord(item) && typeof item['id'] === 'string' ? [item['id']] : [];
}

async function ids(h: Harness): Promise<string[]> {
  const body = json(await send(h, { path: '/api/projects', headers: bearer() }));
  const data = isRecord(body) ? body['data'] : undefined;
  const projects: unknown = isRecord(data) ? data['projects'] : undefined;
  return Array.isArray(projects) ? projects.flatMap(idOf) : [];
}

describe('project hub follows the registry while the daemon runs', () => {
  it('picks up a project added and one removed by the CLI functions, and ends its event stream', async () => {
    const h = await startHarness();
    try {
      assert.deepEqual(await ids(h), ['alpha']);
      const extra = makeApiProject(h.root, 'extra');
      const added = await addProject(h.dataDir, h.stub.path, extra);
      assert.ok(added.ok);
      await eventually(async () => (await ids(h)).includes('extra'));
      const stream = await openStream(h, '/api/projects/extra/events', bearer());
      assert.equal(stream.status, 200);
      assert.ok(removeProject(h.dataDir, 'extra').ok);
      await eventually(async () => !(await ids(h)).includes('extra'));
      await eventually(() => stream.ended());
      assert.equal((await send(h, { path: '/api/projects/extra', headers: bearer() })).status, 404);
    } finally {
      await h.close();
    }
  });

  it('makes an unavailable project available once it is initialised', async () => {
    const h = await startHarness({ projects: [{ name: 'later', initialised: false }] });
    try {
      assert.equal(h.hub.get('later')?.available, false);
      const path = h.projectPath('later');
      mkdirSync(join(path, '.tinysdd'));
      cpSync(FIXTURE_PROJECT, join(path, '.tinysdd'), { recursive: true });
      writeFileSync(join(path, '.tinysdd', 'config.json'), '{"schemaVersion":1}\n');
      await eventually(() => h.hub.get('later')?.available === true);
      assert.ok(h.announced.some((line) => /project later .* unavailable: PROJECT_NOT_INITIALISED/.test(line)));
    } finally {
      await h.close();
    }
  });

  it('revalidate waits for a check that is already underway, and checks again after it', async () => {
    const h = await startHarness({ projects: [{ name: 'later', initialised: false }] });
    try {
      const path = h.projectPath('later');
      mkdirSync(join(path, '.tinysdd'));
      cpSync(FIXTURE_PROJECT, join(path, '.tinysdd'), { recursive: true });
      writeFileSync(join(path, '.tinysdd', 'config.json'), '{"schemaVersion":1}\n');
      const first = h.hub.revalidate();
      // The folder watcher or the timer is the usual first caller; the init handler is the second and must not return early.
      await h.hub.revalidate();
      assert.equal(h.hub.get('later')?.available, true, 'the second caller returns only once the project is usable');
      await first;
    } finally {
      await h.close();
    }
  });

  it('keeps what it has while the registry is unreadable and recovers when it is fixed', async () => {
    const h = await startHarness();
    try {
      writeFileSync(join(h.dataDir, 'projects.json'), '{ broken');
      await h.hub.reload();
      assert.deepEqual(await ids(h), ['alpha']);
      assert.ok(h.announced.some((line) => line.includes('project registry unusable')));
      writeFileSync(join(h.dataDir, 'projects.json'), '{"schemaVersion":1,"projects":[]}');
      await eventually(async () => (await ids(h)).length === 0);
    } finally {
      await h.close();
    }
  });
});
