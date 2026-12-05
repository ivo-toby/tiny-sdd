// A real settings service for browser tests: a config file and the live settings built from it, in a temp folder.
// `review` and `settings` go to `startHarness`; both read the same live settings, as the daemon wires them.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProjectHub } from '../dist/projects/hub.js';
import { loadConfig } from '../dist/config.js';
import { createReviewService } from '../dist/review/wiring.js';
import { createLiveSettings, type LiveSettings } from '../dist/settings/live-settings.js';
import { createSettingsService } from '../dist/settings/service.js';
import type { Stub } from '../dist/tinysdd/stub-binary.js';

const REVIEW_PROMPT = fileURLToPath(new URL('../dist/review/reviewer-prompt.md', import.meta.url));

/** The access key in the config file: a value the page must never show. */
export const CONFIG_KEY = 'c0ffee11c0ffee11c0ffee11c0ffee11c0ffee11c0ffee11c0ffee11c0ffee11';
export const ENV_NAME = 'SETTINGS_E2E_HOLDER';
export const ENV_VALUE = 'env-value-that-must-never-show';

export interface SettingsRig {
  readonly configFile: () => string;
  readonly review: (context: { readonly hub: ProjectHub; readonly dataDir: string; readonly stub: Stub; readonly root: string }) => ReturnType<typeof createReviewService>;
  readonly settings: (context: { readonly hub: ProjectHub; readonly dataDir: string; readonly root: string }) => ReturnType<typeof createSettingsService>;
}

export function createSettingsRig(): SettingsRig {
  process.env[ENV_NAME] = ENV_VALUE;
  let live: LiveSettings | undefined;
  let configFile = '';
  const ensureLive = (root: string, dataDir: string): LiveSettings => {
    if (live !== undefined) {
      return live;
    }
    const folder = join(root, 'settings-e2e');
    configFile = join(folder, 'config.json');
    mkdirSync(folder, { recursive: true });
    const base = { host: '127.0.0.1', port: 4817, dataDir, accessKey: CONFIG_KEY, controller: { envPassthrough: [ENV_NAME] }, review: { operator: 'ivo' } };
    writeFileSync(configFile, JSON.stringify(base, null, 2), { mode: 0o600 });
    const loaded = loadConfig({ configFile, defaultDataDir: dataDir });
    assert.ok(loaded.ok && loaded.value !== undefined);
    live = createLiveSettings(loaded.value);
    return live;
  };
  return {
    configFile: () => configFile,
    review: ({ hub, dataDir, stub, root }) => createReviewService({ hub, dataDir, binaryPath: stub.path, config: ensureLive(root, dataDir).reviewConfig, promptFile: REVIEW_PROMPT, env: { PATH: process.env['PATH'], HOME: root } }),
    settings: ({ hub, dataDir, root }) => {
      const current = ensureLive(root, dataDir);
      return createSettingsService({ configFile, dataDir, live: current, hub });
    },
  };
}
