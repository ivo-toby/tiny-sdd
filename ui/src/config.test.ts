import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { homedir } from 'node:os';
import { checkExposure, effectiveProjectRoots, loadConfig, loadOrCreateConfig, validateConfig } from './config.js';
import { resolveLocations } from './paths.js';
import { makeTempDir, TEST_ACCESS_KEY } from './testing.js';

const VALID = { host: '127.0.0.1', port: 4817, dataDir: '/data', accessKey: TEST_ACCESS_KEY };

function failureMessage(raw: unknown): string {
  const result = validateConfig(raw, 'cfg.json');
  assert.ok(!result.ok);
  return result.error.message;
}

describe('validateConfig', () => {
  it('accepts a complete config and an optional tinysddBin', () => {
    const result = validateConfig({ ...VALID, tinysddBin: '/bin/tinysdd' }, 'cfg.json');
    assert.deepEqual(result, { ok: true, value: { ...VALID, tinysddBin: '/bin/tinysdd' } });
  });

  it('accepts port 0 and port 65535', () => {
    assert.equal(validateConfig({ ...VALID, port: 0 }, 'c').ok, true);
    assert.equal(validateConfig({ ...VALID, port: 65535 }, 'c').ok, true);
  });

  it('rejects ports outside 0..65535 and non-integers', () => {
    for (const port of [-1, 65536, 1.5, '4817', null]) {
      assert.match(failureMessage({ ...VALID, port }), /"port" must be an integer from 0 to 65535/);
    }
  });

  it('rejects an unknown key by name', () => {
    assert.equal(failureMessage({ ...VALID, colour: 'red' }), 'Invalid config cfg.json: unknown key "colour"');
  });

  it('rejects a missing or empty value', () => {
    assert.equal(failureMessage({ ...VALID, host: '' }), 'Invalid config cfg.json: "host" must not be empty');
    assert.equal(
      failureMessage({ port: 1, dataDir: '/d', accessKey: TEST_ACCESS_KEY }),
      'Invalid config cfg.json: "host" must be a string',
    );
  });

  it('rejects a relative dataDir and a short accessKey without echoing the key', () => {
    assert.equal(failureMessage({ ...VALID, dataDir: 'rel' }), 'Invalid config cfg.json: "dataDir" must be an absolute path');
    const message = failureMessage({ ...VALID, accessKey: 'short-secret' });
    assert.equal(message, 'Invalid config cfg.json: "accessKey" must be at least 32 characters');
  });

  it('rejects a non-object', () => {
    assert.equal(failureMessage([]), 'Invalid config cfg.json: the top level must be a JSON object');
  });
});

describe('projectRoots', () => {
  it('accepts a list of absolute paths', () => {
    const result = validateConfig({ ...VALID, projectRoots: ['/work', '/srv/code'] }, 'cfg.json');
    assert.deepEqual(result, { ok: true, value: { ...VALID, projectRoots: ['/work', '/srv/code'] } });
  });

  it('rejects an empty list, a relative path and a non-list', () => {
    for (const projectRoots of [[], ['rel/dir'], ['/ok', 3], '/work', null]) {
      assert.match(failureMessage({ ...VALID, projectRoots }), /"projectRoots" must be a non-empty list of absolute paths/);
    }
  });

  it('defaults to the home directory and does not write the default into a created file', () => {
    assert.deepEqual(effectiveProjectRoots({}), [homedir()]);
    assert.deepEqual(effectiveProjectRoots({ projectRoots: ['/work'] }), ['/work']);
    const root = makeTempDir();
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: join(root, 'cfg'), TINY_SDD_UI_DATA_DIR: join(root, 'data') }, root);
    const loaded = loadOrCreateConfig(locations);
    assert.ok(loaded.ok);
    assert.equal(loaded.value.config.projectRoots, undefined);
    assert.doesNotMatch(readFileSync(locations.configFile, 'utf8'), /projectRoots/);
  });
});

describe('loadOrCreateConfig', () => {
  it('creates the file with defaults, mode 0600 and a random 64 hex key', () => {
    const root = makeTempDir();
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: join(root, 'cfg'), TINY_SDD_UI_DATA_DIR: join(root, 'data') }, root);
    const result = loadOrCreateConfig(locations);
    assert.ok(result.ok);
    assert.equal(result.value.created, true);
    assert.equal(statSync(locations.configFile).mode & 0o777, 0o600);
    assert.equal(statSync(join(root, 'cfg')).mode & 0o777, 0o700);
    const { config } = result.value;
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.port, 4817);
    assert.equal(config.dataDir, join(root, 'data'));
    assert.match(config.accessKey, /^[0-9a-f]{64}$/);
    const onDisk: unknown = JSON.parse(readFileSync(locations.configFile, 'utf8'));
    assert.deepEqual(onDisk, { host: '127.0.0.1', port: 4817, dataDir: join(root, 'data'), accessKey: config.accessKey });
  });

  it('generates a different key each time', () => {
    const keys = [makeTempDir(), makeTempDir()].map((root) => {
      const result = loadOrCreateConfig(resolveLocations({ TINY_SDD_UI_CONFIG_DIR: root }, root));
      return result.ok ? result.value.config.accessKey : '';
    });
    assert.notEqual(keys[0], keys[1]);
  });

  it('reads an existing file without rewriting it', () => {
    const root = makeTempDir();
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: root }, root);
    const text = JSON.stringify({ ...VALID, port: 5000 });
    writeFileSync(locations.configFile, text);
    const result = loadOrCreateConfig(locations);
    assert.ok(result.ok);
    assert.equal(result.value.created, false);
    assert.equal(result.value.config.port, 5000);
    assert.equal(readFileSync(locations.configFile, 'utf8'), text);
  });

  it('lets TINY_SDD_UI_DATA_DIR override the file', () => {
    const root = makeTempDir();
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: root, TINY_SDD_UI_DATA_DIR: '/override' }, root);
    writeFileSync(locations.configFile, JSON.stringify(VALID));
    const result = loadConfig(locations);
    assert.ok(result.ok);
    assert.equal(result.value?.dataDir, '/override');
  });

  it('reports invalid JSON without quoting the file content', () => {
    const root = makeTempDir();
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: root }, root);
    writeFileSync(locations.configFile, `{"accessKey": "${TEST_ACCESS_KEY}" oops`);
    const result = loadOrCreateConfig(locations);
    assert.equal(result.ok, false);
    assert.deepEqual(result.error, {
      code: 'CONFIG_INVALID',
      message: `Invalid config ${locations.configFile}: not valid JSON`,
    });
  });

  it('fails with CONFIG_IO when the config path is a directory', () => {
    const root = makeTempDir();
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: root }, root);
    mkdirSync(locations.configFile);
    const result = loadOrCreateConfig(locations);
    assert.equal(result.ok ? undefined : result.error.code, 'CONFIG_IO');
  });
});

describe('trustProxy, allowedHosts and checkExposure', () => {
  it('accepts both optional keys and keeps them off the defaults', () => {
    const result = validateConfig({ ...VALID, trustProxy: true, allowedHosts: ['a.test:4817'] }, 'cfg.json');
    assert.deepEqual(result, { ok: true, value: { ...VALID, trustProxy: true, allowedHosts: ['a.test:4817'] } });
    assert.deepEqual(validateConfig(VALID, 'cfg.json'), { ok: true, value: VALID });
  });

  it('rejects a wrong type for either key', () => {
    assert.match(failureMessage({ ...VALID, trustProxy: 'yes' }), /"trustProxy" must be true or false/);
    for (const allowedHosts of ['a.test', [1], [''], null]) {
      assert.match(failureMessage({ ...VALID, allowedHosts }), /"allowedHosts" must be a list of non-empty strings/);
    }
  });

  it('refuses a wildcard host without allowedHosts and explains why', () => {
    for (const host of ['0.0.0.0', '::']) {
      const refused = checkExposure({ ...VALID, host }, '/etc/cfg.json');
      assert.ok(!refused.ok);
      assert.equal(refused.error.code, 'CONFIG_INVALID');
      assert.match(refused.error.message, /DNS rebinding/);
      assert.match(refused.error.message, /allowedHosts/);
      assert.equal(checkExposure({ ...VALID, host, allowedHosts: [] }, 'c').ok, false);
      assert.equal(checkExposure({ ...VALID, host, allowedHosts: ['x.test'] }, 'c').ok, true);
    }
    assert.equal(checkExposure(VALID, 'c').ok, true);
    assert.equal(checkExposure({ ...VALID, host: '10.0.0.5' }, 'c').ok, true);
  });
});
