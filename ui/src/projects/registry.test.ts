import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { makeProjectDir, stubInvalid, stubOk } from './fixtures.js';
import {
  addProject,
  listProjects,
  loadRegistry,
  registryPath,
  removeProject,
  slugify,
  validateAllProjects,
  writeFileAtomic,
} from './registry.js';

interface Setup {
  readonly root: string;
  readonly dataDir: string;
  readonly bin: string;
}

function setup(): Setup {
  const root = makeTempDir();
  return { root, dataDir: join(root, 'data'), bin: stubOk(root) };
}

function codeOf(result: { readonly ok: boolean; readonly error?: { readonly code: string } }): string {
  return result.ok ? 'ok' : (result.error?.code ?? 'unknown');
}

describe('add, list and remove', () => {
  it('adds a project, lists it, and removes it', async () => {
    const { root, dataDir, bin } = setup();
    const path = makeProjectDir(root, 'alpha');
    const added = await addProject(dataDir, bin, path, { name: 'Alpha App', now: () => new Date('2026-01-02T03:04:05Z') });
    assert.ok(added.ok);
    assert.deepEqual(added.value, { id: 'alpha-app', path, name: 'Alpha App', addedAt: '2026-01-02T03:04:05.000Z' });
    const listed = listProjects(dataDir);
    assert.ok(listed.ok);
    assert.deepEqual(listed.value, [added.value]);
    const removed = removeProject(dataDir, 'alpha-app');
    assert.ok(removed.ok);
    assert.deepEqual(removed.value, added.value);
    const after = listProjects(dataDir);
    assert.ok(after.ok);
    assert.deepEqual(after.value, []);
  });

  it('defaults the name to the folder name and writes the documented file shape with mode 0600', async () => {
    const { root, dataDir, bin } = setup();
    const path = makeProjectDir(root, 'My Project');
    const added = await addProject(dataDir, bin, path);
    assert.ok(added.ok);
    assert.equal(added.value.name, 'My Project');
    assert.equal(added.value.id, 'my-project');
    const file = registryPath(dataDir);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(parsed, { schemaVersion: 1, projects: [added.value] });
  });

  it('gives colliding names a numeric suffix and never changes an id', async () => {
    const { root, dataDir, bin } = setup();
    const first = await addProject(dataDir, bin, makeProjectDir(root, 'one'), { name: 'App' });
    const second = await addProject(dataDir, bin, makeProjectDir(root, 'two'), { name: 'App' });
    const third = await addProject(dataDir, bin, makeProjectDir(root, 'three'), { name: 'app' });
    assert.ok(first.ok && second.ok && third.ok);
    assert.deepEqual([first.value.id, second.value.id, third.value.id], ['app', 'app-2', 'app-3']);
    assert.ok(removeProject(dataDir, 'app').ok);
    const ids = listProjects(dataDir);
    assert.ok(ids.ok);
    assert.deepEqual(ids.value.map((project) => project.id), ['app-2', 'app-3']);
  });

  it('refuses an unknown id on remove', () => {
    const { dataDir } = setup();
    assert.equal(codeOf(removeProject(dataDir, 'ghost')), 'PROJECT_NOT_FOUND');
  });

  it('slugifies odd names', () => {
    assert.equal(slugify('  Hello, World! '), 'hello-world');
    assert.equal(slugify('###'), 'project');
  });
});

describe('duplicates and validation on add', () => {
  it('refuses the same path twice, also through a relative-looking path and a symlink', async () => {
    const { root, dataDir, bin } = setup();
    const path = makeProjectDir(root, 'real');
    const link = join(root, 'link');
    symlinkSync(path, link);
    assert.ok((await addProject(dataDir, bin, path)).ok);
    assert.equal(codeOf(await addProject(dataDir, bin, path)), 'PROJECT_ALREADY_REGISTERED');
    assert.equal(codeOf(await addProject(dataDir, bin, link)), 'PROJECT_ALREADY_REGISTERED');
    assert.equal(codeOf(await addProject(dataDir, bin, `${path}/../real/.`)), 'PROJECT_ALREADY_REGISTERED');
    const listed = listProjects(dataDir);
    assert.ok(listed.ok);
    assert.equal(listed.value.length, 1);
  });

  it('stores the real path when added through a symlink', async () => {
    const { root, dataDir, bin } = setup();
    const path = makeProjectDir(root, 'target');
    symlinkSync(path, join(root, 'alias'));
    const added = await addProject(dataDir, bin, join(root, 'alias'));
    assert.ok(added.ok);
    assert.equal(added.value.path, path);
  });

  it('does not write the registry when validation fails', async () => {
    const { root, dataDir, bin } = setup();
    assert.equal(codeOf(await addProject(dataDir, bin, join(root, 'missing'))), 'PROJECT_PATH_MISSING');
    assert.equal(codeOf(await addProject(dataDir, bin, makeProjectDir(root, 'g', { git: false }))), 'PROJECT_NOT_A_GIT_REPO');
    assert.equal(codeOf(await addProject(dataDir, bin, makeProjectDir(root, 'i', { initialised: false }))), 'PROJECT_NOT_INITIALISED');
    assert.equal(codeOf(await addProject(dataDir, stubInvalid(root), makeProjectDir(root, 'c'))), 'PROJECT_CONFIG_INVALID');
    assert.equal(existsSync(registryPath(dataDir)), false);
  });
});

describe('a project that becomes invalid between two starts', () => {
  it('stays registered and is reported unavailable, then recovers', async () => {
    const { root, dataDir, bin } = setup();
    const path = makeProjectDir(root, 'flaky');
    assert.ok((await addProject(dataDir, bin, path)).ok);
    const first = await validateAllProjects(dataDir, bin);
    assert.ok(first.ok);
    assert.equal(first.value[0]?.available, true);
    const second = await validateAllProjects(dataDir, stubInvalid(root));
    assert.ok(second.ok);
    const status = second.value[0];
    assert.ok(status !== undefined && !status.available);
    assert.equal(status.reason.code, 'PROJECT_CONFIG_INVALID');
    const listed = listProjects(dataDir);
    assert.ok(listed.ok);
    assert.equal(listed.value.length, 1);
    const third = await validateAllProjects(dataDir, bin);
    assert.ok(third.ok);
    assert.equal(third.value[0]?.available, true);
  });
});

describe('registry file handling', () => {
  it('rejects another schemaVersion and leaves the file untouched', async () => {
    const { root, dataDir, bin } = setup();
    mkdirSync(dataDir, { recursive: true });
    const text = '{"schemaVersion":2,"projects":[]}';
    writeFileSync(registryPath(dataDir), text);
    assert.equal(codeOf(loadRegistry(dataDir)), 'REGISTRY_UNSUPPORTED_VERSION');
    assert.equal(codeOf(await addProject(dataDir, bin, makeProjectDir(root, 'p'))), 'REGISTRY_UNSUPPORTED_VERSION');
    assert.equal(readFileSync(registryPath(dataDir), 'utf8'), text);
  });

  it('rejects invalid shapes and invalid JSON explicitly', () => {
    const { dataDir } = setup();
    mkdirSync(dataDir, { recursive: true });
    const cases = [
      'not json',
      '[]',
      '{"schemaVersion":1}',
      '{"schemaVersion":1,"projects":[{"id":"a"}]}',
      '{"schemaVersion":1,"projects":[{"id":"a","path":"rel","name":"a","addedAt":"x"}]}',
      '{"schemaVersion":1,"projects":[{"id":"a","path":"/a","name":"a","addedAt":"x"},{"id":"a","path":"/b","name":"b","addedAt":"x"}]}',
    ];
    for (const text of cases) {
      writeFileSync(registryPath(dataDir), text);
      assert.equal(codeOf(loadRegistry(dataDir)), 'REGISTRY_INVALID', text);
    }
  });

  it('reads a project\'s review and reviewer overrides, and refuses bad ones', () => {
    const { dataDir } = setup();
    mkdirSync(dataDir, { recursive: true });
    const entry = (extra: string): string => `{"schemaVersion":1,"projects":[{"id":"a","path":"/a","name":"a","addedAt":"x"${extra}}]}`;
    writeFileSync(registryPath(dataDir), entry(',"review":{"enabled":true,"threshold":"P1"},"reviewer":{"model":"m2"}'));
    const loaded = loadRegistry(dataDir);
    assert.ok(loaded.ok);
    assert.deepEqual(loaded.value.projects[0]?.review, { enabled: true, threshold: 'P1', maxRounds: undefined, maxQuestions: undefined, autoAccept: undefined, operator: undefined });
    assert.deepEqual(loaded.value.projects[0].reviewer, { agent: undefined, provider: undefined, model: 'm2', thinking: undefined });
    for (const extra of [',"review":{"enabled":"yes"}', ',"review":{"threshold":"P9"}', ',"review":[]', ',"reviewer":{"piBin":"/bin/sh"}', ',"reviewer":{"model":"-x"}', ',"review":{"bogus":1}']) {
      writeFileSync(registryPath(dataDir), entry(extra));
      assert.equal(codeOf(loadRegistry(dataDir)), 'REGISTRY_INVALID', extra);
    }
  });

  it('treats a missing file as an empty registry', () => {
    const { dataDir } = setup();
    const loaded = loadRegistry(dataDir);
    assert.ok(loaded.ok);
    assert.deepEqual(loaded.value, { schemaVersion: 1, projects: [] });
  });
});

describe('atomic write', () => {
  it('keeps the old content and leaves no temp file when the rename fails', () => {
    const { root } = setup();
    const file = join(root, 'projects.json');
    writeFileAtomic(file, 'old');
    assert.throws(
      () => {
        writeFileAtomic(file, 'new', () => {
          throw new Error('disk gone');
        });
      },
      /disk gone/,
    );
    assert.equal(readFileSync(file, 'utf8'), 'old');
    assert.deepEqual(readdirSync(root).filter((entry) => entry.endsWith('.tmp')), []);
  });

  it('replaces the content and leaves no temp file on success', () => {
    const { root } = setup();
    const file = join(root, 'projects.json');
    writeFileAtomic(file, 'one');
    writeFileAtomic(file, 'two');
    assert.equal(readFileSync(file, 'utf8'), 'two');
    assert.deepEqual(readdirSync(root).filter((entry) => entry.endsWith('.tmp')), []);
  });
});
