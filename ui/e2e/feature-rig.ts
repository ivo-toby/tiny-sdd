// The document loop in a real Chromium: the daemon with the real `tinysdd` CLI of this checkout, the scripted fake Pi as writer and
// reviewer (`FAKE_PI_SCRIPT`) and a real settings service for the operator name. The project is a git work tree that `tinysdd init`
// made in the test, with the files of the artifact-format example the scripted writer copies its documents from.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { eventually, startHarness, type Harness } from '../dist/api/harness.js';
import { createFakePi } from '../dist/conversations/fake-pi.js';
import { prepareFixture, type Step } from '../dist/features/engine-rig.js';
import { createFeatureService } from '../dist/features/wiring.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';
import { writeStubBinary } from '../dist/testing.js';
import { createSettingsRig } from './settings-rig.ts';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const WRITER_PROMPT = fileURLToPath(new URL('../dist/features/writer-prompt.md', import.meta.url));
const REVIEWER_PROMPT = fileURLToPath(new URL('../dist/features/doc-reviewer-prompt.md', import.meta.url));
export const DESKTOP = { width: 1280, height: 900 };
export const PHONE = { width: 400, height: 800 };
export const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const OLD_HELP = '{"ok":true,"data":{"help":"tinysdd change <subcommand> [flags]\\\\n\\\\n  validate  Validate a change file.\\\\n  export    Export a slice bundle."}}';

export interface FeatureRig {
  readonly harness: Harness;
  readonly project: string;
  readonly fixture: string;
  setScript(steps: readonly Step[]): void;
  open(browser: Browser, options?: { readonly size?: { readonly width: number; readonly height: number }; readonly scheme?: 'light' | 'dark'; readonly path?: string }): Promise<{ readonly context: BrowserContext; readonly page: Page; readonly problems: string[] }>;
}

export interface RigOptions {
  /** A `tinysdd` that lists only `validate` and `export` under `change`. */
  readonly oldCli?: boolean;
}

/** Copies the example project's files into the work tree and runs the real `tinysdd init`, so `change` and `register` have what they read. */
function prepareProject(project: string, fixture: string): void {
  for (const name of ['specs', 'src', 'tests', 'README.md']) {
    cpSync(join(fixture, name), join(project, name), { recursive: true });
  }
  execFileSync(process.execPath, [REAL_CLI, '--json', '--project', project, 'init'], { stdio: 'ignore' });
}

export async function startFeatureRig(options: RigOptions = {}): Promise<FeatureRig> {
  const settingsRig = createSettingsRig();
  let scriptFile = '';
  const harness = await startHarness({
    projects: [{ name: 'alpha', initialised: options.oldCli === true }],
    server: { staticRoot: WEB_ROOT },
    settings: settingsRig.settings,
    features: ({ hub, dataDir, root }) => {
      const piBin = createFakePi(root);
      scriptFile = join(root, 'script.json');
      writeFileSync(scriptFile, JSON.stringify({ steps: [] }));
      const skillPath = join(root, 'skill');
      mkdirSync(skillPath, { recursive: true });
      writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: tinysdd\ndescription: test\n---\n');
      const binary = options.oldCli === true ? writeStubBinary(root, 'old-tinysdd', OLD_HELP) : REAL_CLI;
      return createFeatureService({
        hub,
        dataDir,
        binary: { path: binary, version: options.oldCli === true ? '0.9.0' : 'test' },
        config: { controller: () => ({ piBin, provider: 'wp', model: 'writer-model', skillPath, envPassthrough: ['FAKE_PI_SCRIPT'] }), documentReviewer: { provider: 'rp', model: 'reviewer-model', piBin, envPassthrough: ['FAKE_PI_SCRIPT'] }, review: { threshold: 'P2', maxRounds: 3 } },
        writerPromptFile: WRITER_PROMPT,
        reviewerPromptFile: REVIEWER_PROMPT,
        env: { PATH: process.env['PATH'], HOME: root, FAKE_PI_SCRIPT: scriptFile },
        skipSkillCheck: true,
      });
    },
  });
  const project = harness.projectPath('alpha');
  const fixture = prepareFixture(harness.root);
  if (options.oldCli !== true) {
    prepareProject(project, fixture);
    await eventually(() => harness.hub.get('alpha')?.available === true, 20_000);
  }
  return {
    harness,
    project,
    fixture,
    setScript(steps) {
      writeFileSync(scriptFile, JSON.stringify({ steps }));
      writeFileSync(`${scriptFile}.counts.json`, '{}');
    },
    async open(browser, opened = {}) {
      const scheme = opened.scheme ?? 'dark';
      const context = await browser.newContext({ viewport: opened.size ?? DESKTOP, colorScheme: scheme, reducedMotion: 'reduce' });
      await context.addInitScript((theme) => {
        window.localStorage.setItem('tsui-theme', theme);
      }, scheme);
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error') {
          problems.push(`console: ${message.text()} ${message.location().url}`);
        }
      });
      await page.goto(`http://127.0.0.1:${String(harness.port)}${opened.path ?? '/p/alpha/features'}`);
      await page.getByLabel('Access key').fill(harness.key);
      await page.getByRole('button', { name: 'Log in' }).click();
      await page.locator('.main-shell').waitFor();
      return { context, page, problems };
    },
  };
}

export function assertQuiet(problems: readonly string[]): void {
  assert.deepEqual(problems, []);
}
