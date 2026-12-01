import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);

async function readJson(path) {
  return JSON.parse(await readFile(fileURLToPath(new URL(path, root)), 'utf8'));
}

// The release step writes one version into all of these (scripts/release.mjs).
test('the ui package and its lock file carry the same version as the core', async () => {
  const [core, ui, lock] = await Promise.all([readJson('package.json'), readJson('ui/package.json'), readJson('ui/package-lock.json')]);
  assert.equal(ui.name, 'tiny-sdd-ui');
  assert.equal(ui.version, core.version, 'ui/package.json version differs from package.json');
  assert.equal(lock.version, core.version, 'ui/package-lock.json version differs from package.json');
  assert.equal(lock.packages[''].version, core.version, 'ui/package-lock.json root package version differs from package.json');
});

test('the ui stays private and out of the published core package', async () => {
  const [core, ui] = await Promise.all([readJson('package.json'), readJson('ui/package.json')]);
  assert.equal(ui.private, true);
  assert.ok(!core.files.some((entry) => entry === 'ui' || entry.startsWith('ui/')));
});
