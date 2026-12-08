// The document loop in a real Chromium: the daemon with the real `tinysdd` CLI of this checkout, the scripted fake Pi as writer and
// reviewer (`FAKE_PI_SCRIPT`) and a real settings service for the operator name. The project is a git work tree that `tinysdd init`
// made in the test, with the files of the artifact-format example the scripted writer copies its documents from.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { eventually, startHarness, type Harness, type HarnessOptions } from '../dist/api/harness.js';
import { createFakePi } from '../dist/conversations/fake-pi.js';
import { prepareFixture, type Step } from '../dist/features/engine-rig.js';
import { createFeatureService } from '../dist/features/wiring.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';
import { makeTempDir, writeStubBinary } from '../dist/testing.js';
import { createSettingsRig } from './settings-rig.ts';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const WRITER_PROMPT = fileURLToPath(new URL('../dist/features/writer-prompt.md', import.meta.url));
const INTERVIEW_PROMPT = fileURLToPath(new URL('../dist/features/interview-prompt.md', import.meta.url));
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
  /** `tinysdd change new`, as an operator would run it in a terminal. */
  createChange(id: string, title: string): void;
  open(browser: Browser, options?: { readonly size?: { readonly width: number; readonly height: number }; readonly scheme?: 'light' | 'dark'; readonly path?: string }): Promise<{ readonly context: BrowserContext; readonly page: Page; readonly problems: string[] }>;
}

export interface RigOptions {
  /** A `tinysdd` that lists only `validate` and `export` under `change`. */
  readonly oldCli?: boolean;
  /** No controller setting at all: the interview and the writer are refused. */
  readonly noController?: boolean;
  /** The time limit of every model turn, in milliseconds; for a test that needs a turn to fail. */
  readonly runTimeoutMs?: number;
  /** `review.maxQuestions`. */
  readonly maxQuestions?: number;
  /** Absolute path of a `next` answer of the stand-in CLI: the parts of the project, which the daemon's snapshot shows. */
  readonly next?: string;
}

/** A `next` answer with no part: the project starts without any. */
function emptyParts(): string {
  const file = join(makeTempDir(), 'next.json');
  writeFileSync(file, JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks: [], next: null } }));
  return file;
}

/** Copies the example project's files into the work tree and runs the real `tinysdd init`, so `change` and `register` have what they read. */
function prepareProject(project: string, fixture: string): void {
  for (const name of ['specs', 'src', 'tests', 'README.md']) {
    cpSync(join(fixture, name), join(project, name), { recursive: true });
  }
  execFileSync(process.execPath, [REAL_CLI, '--json', '--project', project, 'init'], { stdio: 'ignore' });
}

const READY_MS = 20_000;

/** The feature service of the rig: the fake Pi as writer and reviewer, the real CLI (or the old stand-in), the script file in its env. */
function serviceFor(options: RigOptions, scriptFile: string): NonNullable<HarnessOptions['features']> {
  return ({ hub, dataDir, root }) => {
    const piBin = createFakePi(root);
    writeFileSync(scriptFile, JSON.stringify({ steps: [] }));
    const skillPath = join(root, 'skill');
    mkdirSync(skillPath, { recursive: true });
    writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: tinysdd\ndescription: test\n---\n');
    const old = options.oldCli === true;
    const binary = old ? writeStubBinary(root, 'old-tinysdd', OLD_HELP) : REAL_CLI;
    return createFeatureService({
      hub,
      dataDir,
      binary: { path: binary, version: old ? '0.9.0' : 'test' },
      config: { controller: () => (options.noController === true ? undefined : { piBin, provider: 'wp', model: 'writer-model', skillPath, envPassthrough: ['FAKE_PI_SCRIPT'] }), documentReviewer: { provider: 'rp', model: 'reviewer-model', piBin, envPassthrough: ['FAKE_PI_SCRIPT'] }, review: { threshold: 'P2', maxRounds: 3, ...(options.maxQuestions === undefined ? {} : { maxQuestions: options.maxQuestions }) } },
      writerPromptFile: WRITER_PROMPT,
      interviewPromptFile: INTERVIEW_PROMPT,
      reviewerPromptFile: REVIEWER_PROMPT,
      env: { PATH: process.env['PATH'], HOME: root, FAKE_PI_SCRIPT: scriptFile },
      skipSkillCheck: true,
      ...(options.runTimeoutMs === undefined ? {} : { runTimeoutMs: options.runTimeoutMs }),
    });
  };
}

export async function startFeatureRig(options: RigOptions = {}): Promise<FeatureRig> {
  const settingsRig = createSettingsRig();
  const scriptFile = join(makeTempDir(), 'script.json');
  const harness = await startHarness({ projects: [{ name: 'alpha', initialised: options.oldCli === true, withRun: true }], server: { staticRoot: WEB_ROOT }, settings: settingsRig.settings, features: serviceFor(options, scriptFile), next: options.next ?? emptyParts() });
  const project = harness.projectPath('alpha');
  const fixture = prepareFixture(harness.root);
  if (options.oldCli !== true) {
    prepareProject(project, fixture);
    await eventually(() => harness.hub.get('alpha')?.available === true, READY_MS);
  }
  return {
    harness,
    project,
    fixture,
    setScript(steps) {
      writeFileSync(scriptFile, JSON.stringify({ steps }));
      writeFileSync(`${scriptFile}.counts.json`, '{}');
    },
    createChange(id, title) {
      execFileSync(process.execPath, [REAL_CLI, '--json', '--project', project, 'change', 'new', `--id=${id}`, `--title=${title}`], { stdio: 'ignore' });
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
