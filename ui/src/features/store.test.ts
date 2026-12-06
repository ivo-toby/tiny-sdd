import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { emptyFeature, featureSessionFile, featuresFolder, loadFeatures, saveFeature, withVersion } from './store.js';

const NOW = '2026-12-01T10:00:00.000Z';

describe('the feature store', () => {
  it('keeps one file per feature under the data directory and reads it back', () => {
    const dataDir = makeTempDir();
    const feature = emptyFeature('alpha', 'login', NOW);
    assert.ok(saveFeature(dataDir, feature).ok);
    assert.ok(saveFeature(dataDir, emptyFeature('alpha', 'other', NOW)).ok);
    const loaded = loadFeatures(dataDir, 'alpha');
    assert.ok(loaded.ok);
    assert.deepEqual(loaded.value.features.map((item) => item.featureId).sort(), ['login', 'other']);
    assert.equal(readdirSync(join(featuresFolder(dataDir, 'alpha'), 'state')).length, 2);
    assert.deepEqual(loadFeatures(dataDir, 'beta'), { ok: true, value: { features: [], skipped: [] } });
  });

  it('reports a file it cannot read and leaves it where it is', () => {
    const dataDir = makeTempDir();
    saveFeature(dataDir, emptyFeature('alpha', 'login', NOW));
    const folder = join(featuresFolder(dataDir, 'alpha'), 'state');
    writeFileSync(join(folder, 'broken.json'), '{nope');
    writeFileSync(join(folder, 'wrong.json'), JSON.stringify({ schemaVersion: 9 }));
    const loaded = loadFeatures(dataDir, 'alpha');
    assert.ok(loaded.ok);
    assert.equal(loaded.value.features.length, 1);
    assert.deepEqual(loaded.value.skipped.sort(), ['broken.json', 'wrong.json']);
    assert.equal(readFileSync(join(folder, 'broken.json'), 'utf8'), '{nope');
  });

  it('refuses a project id that is not a safe folder name', () => {
    const loaded = loadFeatures(makeTempDir(), '../escape');
    assert.ok(!loaded.ok);
    assert.equal(loaded.error.code, 'PROJECT_NOT_FOUND');
  });

  it('keeps session files of one feature apart and inside the feature folder', () => {
    const dataDir = makeTempDir();
    const one = featureSessionFile(dataDir, 'alpha', 'login', 'brief-writer');
    const two = featureSessionFile(dataDir, 'alpha', 'other', 'brief-writer');
    assert.notEqual(one, two);
    assert.ok(one.startsWith(featuresFolder(dataDir, 'alpha')));
    mkdirSync(join(featuresFolder(dataDir, 'alpha'), 'sessions'), { recursive: true });
  });

  it('numbers a version only when the digest differs from the newest', () => {
    const base = emptyFeature('alpha', 'login', NOW);
    const first = withVersion(base, 'brief', { digest: 'a', at: NOW, cause: 'observed' });
    assert.equal(withVersion(first, 'brief', { digest: 'a', at: NOW, cause: 'writer' }), first);
    const second = withVersion(first, 'brief', { digest: 'b', at: NOW, cause: 'writer' });
    assert.deepEqual(second.versions.brief?.map((version) => [version.n, version.digest]), [[1, 'a'], [2, 'b']]);
    assert.equal(withVersion(second, 'brief', { digest: 'a', at: NOW, cause: 'proposal' }).versions.brief?.at(-1)?.n, 3);
  });
});
