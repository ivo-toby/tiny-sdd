import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { writeFileAtomic } from '../projects/registry.js';
import { makeTempDir } from '../testing.js';
import { patchConfigFile } from './config-file.js';
import { mergeSection, withKey } from './merge.js';

const KEY = 'c0ffee00'.repeat(8);

function configIn(extra: Record<string, unknown> = {}): string {
  const dir = makeTempDir();
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ host: '127.0.0.1', port: 4817, dataDir: join(dir, 'data'), accessKey: KEY, ...extra }, null, 2));
  return file;
}

describe('patchConfigFile', () => {
  it('writes the validated config and returns it', () => {
    const file = configIn();
    const result = patchConfigFile(file, { review: { enabled: true } });
    assert.ok(result.ok);
    assert.equal(result.value.review?.enabled, true);
    assert.equal(result.value.accessKey, KEY);
    assert.ok(readFileSync(file, 'utf8').endsWith('\n'));
  });

  it('refuses when the file on disk is already invalid and changes nothing', () => {
    const file = configIn({ controller: { thinking: 'bogus' } });
    const before = readFileSync(file, 'utf8');
    const result = patchConfigFile(file, { port: 5000 });
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'CONFIG_INVALID');
    assert.equal(readFileSync(file, 'utf8'), before);
  });

  it('reports a missing file as CONFIG_IO', () => {
    const result = patchConfigFile(join(makeTempDir(), 'nope.json'), { port: 5000 });
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'CONFIG_IO');
  });

  it('names the key in the unknown-field message and says the access key is out of reach', () => {
    const result = patchConfigFile(configIn(), { accessKey: 'x' });
    assert.ok(!result.ok);
    assert.equal(result.error.code, 'SETTINGS_UNKNOWN_FIELD');
    assert.match(result.error.message, /accessKey/u);
    assert.ok(!result.error.message.includes(KEY));
  });

  it('never echoes a rejected value', () => {
    const result = patchConfigFile(configIn(), { controller: { model: `--${KEY}` } });
    assert.ok(!result.ok);
    assert.ok(!result.error.message.includes(KEY));
  });
});

describe('writeFileAtomic', () => {
  it('keeps the old file and removes the temp file when the rename fails', () => {
    const dir = makeTempDir();
    const file = join(dir, 'config.json');
    writeFileSync(file, 'old');
    const failing = (): void => {
      throw new Error('rename failed');
    };
    assert.throws(() => {
      writeFileAtomic(file, 'new', failing);
    });
    assert.equal(readFileSync(file, 'utf8'), 'old');
    assert.deepEqual(readdirSync(dir), ['config.json']);
  });

  it('writes to a temp file in the same directory with the requested mode', () => {
    const dir = makeTempDir();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'config.json');
    const seen: string[] = [];
    writeFileAtomic(file, 'new', (from, to) => {
      seen.push(from);
      assert.equal(statSync(from).mode & 0o777, 0o640);
      writeFileSync(to, readFileSync(from));
    }, 0o640);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.startsWith(`${file}.`), true);
  });
});

describe('merge helpers', () => {
  it('merges key by key, clears with null and drops an emptied section', () => {
    assert.deepEqual(mergeSection({ a: 1, b: 2 }, { b: null, c: 3 }), { a: 1, c: 3 });
    assert.equal(mergeSection({ a: 1 }, { a: null }), undefined);
    assert.equal(mergeSection({ a: 1 }, null), undefined);
    assert.ok(mergeSection({ a: 1 }, 'x') instanceof Error);
    assert.deepEqual(mergeSection(undefined, { a: 1 }), { a: 1 });
  });

  it('sets and removes a key and keeps the order', () => {
    assert.deepEqual(Object.keys(withKey({ a: 1, b: 2, c: 3 }, 'b', 9)), ['a', 'b', 'c']);
    assert.deepEqual(withKey({ a: 1, b: 2 }, 'a', undefined), { b: 2 });
    assert.deepEqual(Object.keys(withKey({ a: 1 }, 'z', 0)), ['a', 'z']);
  });
});
