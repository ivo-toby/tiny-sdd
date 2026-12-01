import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateConfig } from '../config.js';
import { parseRegistry } from '../projects/registry.js';

const BASE = { host: '127.0.0.1', port: 0, dataDir: '/tmp/d', accessKey: 'k'.repeat(32) };
const PROJECT = { id: 'a', path: '/tmp/a', name: 'a', addedAt: '2026-12-01T00:00:00.000Z' };

describe('the controller keys', () => {
  it('reads "controller" from the daemon config and refuses a bad one with CONFIG_INVALID', () => {
    const good = validateConfig({ ...BASE, controller: { provider: 'p', model: 'm', envPassthrough: ['KEY'] } }, 'c.json');
    assert.ok(good.ok);
    assert.deepEqual(good.value.controller, { provider: 'p', model: 'm', envPassthrough: ['KEY'] });
    const plain = validateConfig(BASE, 'c.json');
    assert.ok(plain.ok);
    assert.equal('controller' in plain.value, false);
    const bad = validateConfig({ ...BASE, controller: { model: '-x' } }, 'c.json');
    assert.ok(!bad.ok);
    assert.equal(bad.error.code, 'CONFIG_INVALID');
    assert.match(bad.error.message, /"controller.model"/u);
  });

  it('keeps a project override in the registry and refuses an unknown key in it', () => {
    const parsed = parseRegistry({ schemaVersion: 1, projects: [{ ...PROJECT, controller: { model: 'big', thinking: 'high' } }, { ...PROJECT, id: 'b' }] }, 'p.json');
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.projects[0]?.controller, { model: 'big', thinking: 'high' });
    assert.equal(parsed.value.projects[1] !== undefined && 'controller' in parsed.value.projects[1], false);
    const bad = parseRegistry({ schemaVersion: 1, projects: [{ ...PROJECT, controller: { piBin: 'x' } }] }, 'p.json');
    assert.ok(!bad.ok);
    assert.equal(bad.error.code, 'REGISTRY_INVALID');
  });
});
