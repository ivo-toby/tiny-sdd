import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pidFilePath, resolveLocations } from './paths.js';

describe('resolveLocations', () => {
  it('falls back to the home directory', () => {
    assert.deepEqual(resolveLocations({}, '/home/u'), {
      configFile: '/home/u/.config/tiny-sdd-ui/config.json',
      defaultDataDir: '/home/u/.local/state/tiny-sdd-ui',
    });
  });

  it('uses the XDG variables', () => {
    const locations = resolveLocations({ XDG_CONFIG_HOME: '/x/cfg', XDG_STATE_HOME: '/x/state' }, '/home/u');
    assert.equal(locations.configFile, '/x/cfg/tiny-sdd-ui/config.json');
    assert.equal(locations.defaultDataDir, '/x/state/tiny-sdd-ui');
  });

  it('ignores a relative XDG value', () => {
    const locations = resolveLocations({ XDG_CONFIG_HOME: 'relative' }, '/home/u');
    assert.equal(locations.configFile, '/home/u/.config/tiny-sdd-ui/config.json');
  });

  it('lets the tiny-sdd-ui variables win and marks the data directory as overridden', () => {
    const locations = resolveLocations(
      { XDG_CONFIG_HOME: '/x/cfg', TINY_SDD_UI_CONFIG_DIR: '/t/cfg', TINY_SDD_UI_DATA_DIR: '/t/data' },
      '/home/u',
    );
    assert.deepEqual(locations, {
      configFile: '/t/cfg/config.json',
      defaultDataDir: '/t/data',
      dataDirOverride: '/t/data',
    });
  });

  it('treats an empty override as unset', () => {
    const locations = resolveLocations({ TINY_SDD_UI_CONFIG_DIR: '', TINY_SDD_UI_DATA_DIR: '' }, '/home/u');
    assert.equal(locations.configFile, '/home/u/.config/tiny-sdd-ui/config.json');
    assert.equal('dataDirOverride' in locations, false);
  });
});

describe('pidFilePath', () => {
  it('lives in the data directory', () => {
    assert.equal(pidFilePath('/d'), '/d/tiny-sdd-ui.pid');
  });
});
