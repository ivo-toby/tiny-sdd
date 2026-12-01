import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { runTinysddJson } from './cli-envelope.js';
import { makeProjectDir, stubInvalid, stubOk } from './fixtures.js';
import { validateProjectPath, validateProjects } from './validate.js';

function codeOf(result: Awaited<ReturnType<typeof validateProjectPath>>): string {
  return result.ok ? 'ok' : result.error.code;
}

describe('validateProjectPath', () => {
  const root = makeTempDir();
  const bin = stubOk(root);

  it('accepts a git work tree with a valid TinySDD config', async () => {
    const project = makeProjectDir(root, 'good');
    assert.equal(codeOf(await validateProjectPath(project, bin)), 'ok');
  });

  it('reports a missing path', async () => {
    assert.equal(codeOf(await validateProjectPath(join(root, 'nope'), bin)), 'PROJECT_PATH_MISSING');
  });

  it('reports a file that is not a directory', async () => {
    const file = join(root, 'plain.txt');
    writeFileSync(file, 'x');
    assert.equal(codeOf(await validateProjectPath(file, bin)), 'PROJECT_NOT_A_DIRECTORY');
  });

  it('reports a folder that is not a git work tree and says what to run', async () => {
    const project = makeProjectDir(root, 'nogit', { git: false });
    const result = await validateProjectPath(project, bin);
    assert.equal(codeOf(result), 'PROJECT_NOT_A_GIT_REPO');
    assert.match(result.ok ? '' : result.error.message, /git init/);
  });

  it('reports GIT_NOT_FOUND when git is not on PATH', async () => {
    const project = makeProjectDir(root, 'gitless');
    const saved = process.env['PATH'];
    process.env['PATH'] = join(root, 'empty-path');
    try {
      assert.equal(codeOf(await validateProjectPath(project, bin)), 'GIT_NOT_FOUND');
    } finally {
      process.env['PATH'] = saved;
    }
  });

  it('reports a git repo without .tinysdd/config.json and says to run tinysdd init', async () => {
    const project = makeProjectDir(root, 'noinit', { initialised: false });
    const result = await validateProjectPath(project, bin);
    assert.equal(codeOf(result), 'PROJECT_NOT_INITIALISED');
    assert.match(result.ok ? '' : result.error.message, /tinysdd init/);
  });

  it('reports an invalid config with the CLI error code and message in details', async () => {
    const project = makeProjectDir(root, 'badcfg');
    const result = await validateProjectPath(project, stubInvalid(root));
    assert.equal(codeOf(result), 'PROJECT_CONFIG_INVALID');
    assert.deepEqual(result.ok ? undefined : result.error.details, { code: 'CONFIG_INVALID', message: 'worker demo has no model' });
  });

  it('reports a binary that cannot run as an invalid config with the reason', async () => {
    const project = makeProjectDir(root, 'garbage');
    const result = await validateProjectPath(project, join(root, 'missing-binary'));
    assert.equal(codeOf(result), 'PROJECT_CONFIG_INVALID');
    assert.match(result.ok ? '' : result.error.message, /Could not validate/);
  });

  it('stops at the first failing step', async () => {
    const project = makeProjectDir(root, 'first', { git: false, initialised: false });
    assert.equal(codeOf(await validateProjectPath(project, stubInvalid(root))), 'PROJECT_NOT_A_GIT_REPO');
  });
});

describe('validateProjects', () => {
  it('marks each project available or unavailable with a reason, keeping all of them', async () => {
    const root = makeTempDir();
    const good = makeProjectDir(root, 'good');
    const bad = makeProjectDir(root, 'bad', { initialised: false });
    const refs = [
      { id: 'good', path: good, name: 'good', addedAt: 'x' },
      { id: 'bad', path: bad, name: 'bad', addedAt: 'x' },
    ];
    const statuses = await validateProjects(refs, stubOk(root));
    assert.equal(statuses.length, 2);
    assert.equal(statuses[0]?.available, true);
    const second = statuses[1];
    assert.ok(second !== undefined && !second.available);
    assert.equal(second.reason.code, 'PROJECT_NOT_INITIALISED');
  });
});

describe('runTinysddJson', () => {
  it('parses an error envelope from a non-zero exit', async () => {
    const root = makeTempDir();
    const result = await runTinysddJson(stubInvalid(root), ['config', 'validate'], 5000);
    assert.ok(result.ok);
    assert.deepEqual(result.value, { ok: false, code: 'CONFIG_INVALID', message: 'worker demo has no model' });
  });
});
