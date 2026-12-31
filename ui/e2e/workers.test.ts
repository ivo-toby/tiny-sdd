// The worker part of the settings view in a real Chromium: the daemon with the real `tinysdd` CLI of this checkout (so the CLI's own
// refusals reach the page), a real settings service, Pi's model list from a models.json, and a profile registry in a temp folder.
// Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { eventually, startHarness, type Harness } from '../dist/api/harness.js';
import { isRecord } from '../dist/result.js';
import { makeTempDir } from '../dist/testing.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';
import { createSettingsRig } from './settings-rig.ts';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const LAUNCH = 'launch-00000000-0000-4000-8000-000000000001';
const MODELS = { providers: { titan: { models: [{ id: 'qwen3-coder-30b' }, { id: 'gemma4-26b' }, { id: 'twin-model' }, { id: 'bare-model' }] }, local: { models: [{ id: 'tiny' }] } } };
const START = {
  schemaVersion: 1,
  defaultWorker: 'coder',
  workers: {
    coder: { type: 'pi', provider: 'titan', model: 'gemma4-26b', profile: 'gemma4-v1' },
    second: { type: 'pi', provider: 'titan', model: 'qwen3-coder-30b', profile: 'qwen-v1' },
    third: { type: 'pi', provider: 'local', model: 'tiny' },
  },
};

function profile(id: string, route: string, status: string): Record<string, unknown> {
  return { schemaVersion: 1, id, status, model: { route, contextWindow: 64000, parallel: 2 }, runtime: { thinking: 'medium', reasoning: true }, limits: { timeoutMs: 600000 }, responseBudget: { maxTokens: 16384 }, instructions: '', benchmarks: [] };
}

interface Rig {
  readonly harness: Harness;
  readonly config: string;
  readonly launches: string;
}

function setEnv(registry: string, bundled: string): () => void {
  const wanted: Record<string, string> = { TINYSDD_CONFIG_DIR: join(registry, 'config'), TINYSDD_BUNDLED_PROFILES_DIR: bundled };
  const before = Object.fromEntries(Object.keys(wanted).map((key) => [key, process.env[key]]));
  Object.assign(process.env, wanted);
  return () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
  };
}

interface RigServer {
  readonly profileCatalogUrl?: string | null;
  readonly profileCatalogFetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

async function startRig(real: boolean, extra: RigServer = {}): Promise<Rig> {
  const settingsRig = createSettingsRig();
  const piDir = join(makeTempDir(), 'pi');
  mkdirSync(piDir, { recursive: true });
  writeFileSync(join(piDir, 'models.json'), JSON.stringify(MODELS));
  const harness = await startHarness({
    projects: [{ name: 'alpha', initialised: !real }],
    ...(real ? { hub: { binaryPath: REAL_CLI } } : {}),
    server: { staticRoot: WEB_ROOT, piAgentDir: piDir, ...(real ? { tinysdd: { version: 'test', path: REAL_CLI } } : {}), ...extra },
    settings: settingsRig.settings,
    review: settingsRig.review,
  });
  const project = harness.projectPath('alpha');
  if (real) {
    execFileSync(process.execPath, [REAL_CLI, '--json', '--project', project, 'init'], { stdio: 'ignore' });
  }
  return { harness, config: join(project, '.tinysdd', 'config.json'), launches: join(project, '.tinysdd', 'launches') };
}

async function open(browser: Browser, rig: Rig, options: { size?: { width: number; height: number }; scheme?: 'light' | 'dark' } = {}): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const scheme = options.scheme ?? 'dark';
  const context = await browser.newContext({ viewport: options.size ?? DESKTOP, colorScheme: scheme, reducedMotion: 'reduce' });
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
  await page.goto(`http://127.0.0.1:${String(rig.harness.port)}/p/alpha/settings`);
  await page.getByLabel('Access key').fill(rig.harness.key);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
  return { context, page, problems };
}

function configOf(rig: Rig): { defaultWorker: unknown; workers: Record<string, Record<string, unknown>> } {
  const parsed: unknown = JSON.parse(readFileSync(rig.config, 'utf8'));
  assert.ok(isRecord(parsed) && isRecord(parsed['workers']));
  const workers: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(parsed['workers'])) {
    assert.ok(isRecord(value));
    workers[name] = value;
  }
  return { defaultWorker: parsed['defaultWorker'], workers };
}

function row(page: Page, name: string): Locator {
  return page.locator(`li.worker-row[data-worker="${name}"]`);
}

function adder(page: Page): Locator {
  return page.locator('.worker-row[data-add]');
}

async function pick(row_: Locator, provider: string | null, model: string): Promise<void> {
  if (provider !== null) {
    await row_.getByLabel('Provider').selectOption(provider);
  }
  await row_.getByLabel('Model').selectOption(model);
}

describe('the workers in the settings view of a browser', () => {
  let rig: Rig;
  let old: Rig;
  let browser: Browser;
  let restore: () => void;

  before(async () => {
    const registry = makeTempDir();
    const bundled = join(registry, 'bundled');
    mkdirSync(bundled, { recursive: true });
    for (const entry of [profile('gemma4-v1', 'gemma4-26b', 'baseline'), profile('qwen-v1', 'qwen3-coder-30b', 'proposed'), profile('twin-a-v1', 'twin-model', 'baseline'), profile('twin-b-v1', 'twin-model', 'baseline')]) {
      writeFileSync(join(bundled, `${String(entry['id'])}.json`), JSON.stringify(entry));
    }
    restore = setEnv(registry, bundled);
    rig = await startRig(true);
    old = await startRig(false);
    browser = await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
  });

  after(async () => {
    await browser.close();
    await rig.harness.close();
    await old.harness.close();
    restore();
  });

  beforeEach(async () => {
    writeFileSync(rig.config, `${JSON.stringify(START, null, 2)}\n`);
    rmSync(rig.launches, { recursive: true, force: true });
    await eventually(() => rig.harness.hub.get('alpha')?.available === true, 20_000);
  });

  it('changes the model of a worker, says when it takes effect, and shows the new value after a reload', async () => {
    const { context, page, problems } = await open(browser, rig);
    const coder = row(page, 'coder');
    await coder.waitFor();
    assert.match(await coder.locator('.worker-profile-line').innerText(), /Profile gemma4-v1, measured \(baseline\)/u);
    assert.equal(await coder.getByRole('button', { name: 'Save' }).isDisabled(), true, 'nothing changed yet');
    await pick(coder, null, 'qwen3-coder-30b');
    await coder.locator('.worker-profile-line', { hasText: 'Will use profile qwen-v1, proposed' }).waitFor();
    assert.equal(await coder.locator('.worker-profile-line').getAttribute('data-state'), 'proposed');
    await coder.getByRole('button', { name: 'Save' }).click();
    const status = coder.locator('.settings-status');
    await status.getByText(/^Saved worker coder\. It takes effect at the next worker start/u).waitFor();
    assert.match(await status.innerText(), /Profile qwen-v1 \(proposed, not measured\)/u);
    assert.deepEqual(configOf(rig).workers['coder'], { type: 'pi', provider: 'titan', model: 'qwen3-coder-30b', profile: 'qwen-v1' });
    await page.reload();
    await row(page, 'coder').waitFor();
    assert.equal(await row(page, 'coder').getByLabel('Model').inputValue(), 'qwen3-coder-30b');
    assert.match(await row(page, 'coder').locator('.worker-profile-line').innerText(), /Profile qwen-v1, proposed/u);
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('shows a refusal next to its field, keeps what was typed, and lets a second try through', async () => {
    const { context, page, problems } = await open(browser, rig);
    const second = row(page, 'second');
    await pick(second, null, 'twin-model');
    await second.locator('.worker-profile-line', { hasText: '2 profiles are measured on this model' }).waitFor();
    await second.getByRole('button', { name: 'Save' }).click();
    const refusal = second.locator('.field-error:not([hidden])');
    await refusal.waitFor();
    assert.match(await refusal.innerText(), /twin-a-v1, twin-b-v1/u);
    assert.equal(await refusal.evaluate((node) => node.closest('.sfield')?.querySelector('select')?.id), 'worker-second-profile', 'the refusal sits under the profile field');
    assert.equal(await second.getByLabel('Model').inputValue(), 'twin-model', 'the typed value stays');
    assert.equal(configOf(rig).workers['second']?.['model'], 'qwen3-coder-30b', 'nothing was written');
    await second.getByLabel('Profile').selectOption('twin-b-v1');
    assert.equal(await page.locator('.field-error:not([hidden])').count(), 0, 'an edit clears the marks');
    await second.getByRole('button', { name: 'Save' }).click();
    await second.locator('.settings-status').getByText(/^Saved worker second\./u).waitFor();
    assert.equal(configOf(rig).workers['second']?.['profile'], 'twin-b-v1');
    assert.deepEqual(problems.filter((line) => !line.includes('status of 422')), []);
    await context.close();
  });

  it('says what a model without a profile gets, and never invents settings', async () => {
    const { context, page } = await open(browser, rig);
    const coder = row(page, 'coder');
    await pick(coder, null, 'bare-model');
    const line = coder.locator('.worker-profile-line', { hasText: 'No profile is measured on this model' });
    await line.waitFor();
    assert.equal(await line.getAttribute('data-state'), 'absent');
    assert.match(await line.innerText(), /none are made up/u);
    await coder.getByRole('button', { name: 'Save' }).click();
    await coder.locator('.settings-status').getByText(/The worker has no profile\./u).waitFor();
    assert.equal(configOf(rig).workers['coder']?.['profile'], undefined);
    await context.close();
  });

  it('refuses a change and a removal while a launch of the worker runs, and says so on the row', async () => {
    const directory = join(rig.launches, LAUNCH);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id: LAUNCH, taskId: 'one', worker: 'second', requestedAt: new Date().toISOString(), status: 'running', pid: process.pid }));
    const { context, page } = await open(browser, rig);
    const second = row(page, 'second');
    await second.getByText(/A launch of this worker is running \(launch-0000/u).waitFor();
    await pick(second, null, 'gemma4-26b');
    await second.getByRole('button', { name: 'Save' }).click();
    const refusal = second.locator('.field-error:not([hidden])');
    await refusal.waitFor();
    assert.match(await refusal.innerText(), new RegExp(`a launch of worker second is running \\(${LAUNCH}\\)`, 'u'));
    await second.getByRole('button', { name: 'Remove' }).click();
    await second.getByRole('button', { name: 'Click again to remove' }).click();
    await second.locator('.field-error:not([hidden])').getByText(/a launch of worker second is running/u).waitFor();
    assert.equal(configOf(rig).workers['second']?.['model'], 'qwen3-coder-30b', 'nothing changed');
    await context.close();
  });

  it('adds a worker, makes it the default, and removes it; the default and a worker in use are refused', async () => {
    const { context, page } = await open(browser, rig);
    const add = adder(page);
    await add.getByLabel('Worker name').fill('Bad Name');
    await pick(add, 'titan', 'gemma4-26b');
    await add.getByRole('button', { name: 'Add worker' }).click();
    const nameRefusal = add.locator('.field-error:not([hidden])');
    await nameRefusal.waitFor();
    assert.equal(await nameRefusal.evaluate((node) => node.closest('.sfield')?.querySelector('input')?.id), 'worker-new-name', 'the refusal sits under the name');
    await add.getByLabel('Worker name').fill('helper');
    await add.getByRole('button', { name: 'Add worker' }).click();
    await row(page, 'helper').waitFor();
    assert.match(await add.locator('.settings-status').innerText(), /^Added worker helper\./u);
    assert.equal(await add.getByLabel('Worker name').inputValue(), '', 'the form is empty again');
    assert.equal(configOf(rig).workers['helper']?.['model'], 'gemma4-26b');

    await row(page, 'helper').getByRole('button', { name: 'Make default' }).click();
    await page.locator('.worker-panel > section > .settings-status', { hasText: 'helper is the default worker' }).waitFor();
    await row(page, 'helper').locator('.worker-badge', { hasText: 'default' }).waitFor();
    assert.equal(configOf(rig).defaultWorker, 'helper');
    await row(page, 'coder').getByRole('button', { name: 'Remove' }).click();
    await row(page, 'coder').getByRole('button', { name: 'Click again to remove' }).click();
    await page.locator('.worker-panel > section > .settings-status', { hasText: 'Removed worker coder' }).waitFor();
    await row(page, 'coder').waitFor({ state: 'detached' });
    await row(page, 'helper').getByRole('button', { name: 'Remove' }).click();
    await row(page, 'helper').getByRole('button', { name: 'Click again to remove' }).click();
    const refused = row(page, 'helper').locator('.field-error:not([hidden])');
    await refused.waitFor();
    assert.match(await refused.innerText(), /default worker; choose another first with tinysdd worker default/u);
    assert.deepEqual(Object.keys(configOf(rig).workers).sort(), ['helper', 'second', 'third']);
    await context.close();
  });

  it('keeps unsaved text in a worker row when the page redraws and the workers are read again', async () => {
    const { context, page } = await open(browser, rig);
    const third = row(page, 'third');
    await third.getByLabel('Provider').selectOption('titan');
    await third.getByLabel('Model').selectOption('twin-model');
    await third.locator('.worker-profile-line', { hasText: '2 profiles' }).waitFor();
    await third.evaluate((node) => {
      node.setAttribute('data-same-row', '1');
    });
    const reads = page.waitForResponse((reply) => reply.url().endsWith('/api/projects/alpha/workers'));
    await page.locator('.topbar').getByRole('button', { name: /theme/u }).click();
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await (await reads).finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('li[data-same-row]').count(), 1, 'the row was not rebuilt');
    assert.equal(await third.getByLabel('Model').inputValue(), 'twin-model');
    assert.equal(await third.getByLabel('Provider').inputValue(), 'titan');
    await third.getByRole('button', { name: 'Discard' }).click();
    assert.equal(await third.getByLabel('Model').inputValue(), 'tiny');
    await context.close();
  });

  it('makes an OpenCode worker from names read out of its config file, shows its type, and turns it into a Pi worker', async () => {
    const file = join(makeTempDir(), 'opencode.json');
    writeFileSync(file, JSON.stringify({ provider: { lab: { npm: '@ai-sdk/openai-compatible', options: { apiKey: 'sk-never-shown-0000' }, models: { 'qwen-oc': {}, 'gemma-oc': {} } }, skipme: { npm: '@ai-sdk/anthropic', models: { claude: {} } } } }));
    const { context, page, problems } = await open(browser, rig);
    await row(page, 'coder').locator('.worker-type', { hasText: 'Pi' }).waitFor();
    const add = adder(page);
    await add.getByLabel('Worker name').fill('oc');
    await add.getByLabel('Type').selectOption('opencode');
    assert.equal(await add.getByLabel('Provider').count(), 1, 'only the OpenCode provider field is in the form');
    await add.getByLabel('OpenCode config file').fill(join(file, '..', 'missing.json'));
    await add.getByText(/could not be read/u).waitFor();
    await add.getByLabel('OpenCode config file').fill(file);
    await add.getByText(/Suggestions come from that file: 1 provider\. 1 other provider of the file is left out/u).waitFor();
    assert.deepEqual(await add.locator('datalist[id$="oc-providers"] option').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('value'))), ['lab']);
    await add.getByLabel('Provider').fill('lab');
    await eventually(async () => (await add.locator('datalist[id$="oc-models"] option').count()) === 2, 5000);
    await add.getByLabel('Model').fill('qwen-oc');
    await add.getByRole('button', { name: 'Add worker' }).click();
    await row(page, 'oc').waitFor();
    assert.deepEqual(configOf(rig).workers['oc'], { type: 'opencode', provider: 'lab', model: 'qwen-oc', opencodeConfig: file });
    assert.equal(await page.locator('body').innerText().then((text) => text.includes('sk-never-shown')), false, 'no secret reaches the page');
    const oc = row(page, 'oc');
    await oc.locator('.worker-type', { hasText: 'OpenCode' }).waitFor();
    assert.match(await oc.locator('.worker-summary').innerText(), /^OpenCode · lab · qwen-oc/u);
    assert.equal(await oc.getByLabel('OpenCode config file').inputValue(), file);
    await oc.getByLabel('Type').selectOption('pi');
    assert.equal(await oc.getByLabel('OpenCode config file').count(), 0, 'the file field is gone for Pi');
    await oc.getByRole('button', { name: 'Save' }).click();
    await oc.locator('.settings-status').getByText(/^Saved worker oc\./u).waitFor();
    assert.deepEqual(configOf(rig).workers['oc'], { type: 'pi', provider: 'lab', model: 'qwen-oc' });
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('shows the CLI refusal next to the config file field when an OpenCode worker has none', async () => {
    const { context, page } = await open(browser, rig);
    const second = row(page, 'second');
    await second.getByLabel('Type').selectOption('opencode');
    await second.getByRole('button', { name: 'Save' }).click();
    const refusal = second.locator('.field-error:not([hidden])');
    await refusal.waitFor();
    assert.match(await refusal.innerText(), /needs --opencode-config/u);
    assert.equal(await refusal.evaluate((node) => node.closest('.sfield')?.querySelector('input')?.id), 'worker-second-opencode-config');
    assert.equal(configOf(rig).workers['second']?.['type'], 'pi', 'nothing was written');
    await context.close();
  });

  it('sets the time limit in minutes and the tool calls, shows them after a reload, and an empty field goes back to the default', async () => {
    const { context, page, problems } = await open(browser, rig);
    const second = row(page, 'second');
    await second.waitFor();
    assert.match(await second.locator('.worker-limits summary').innerText(), /Run limits.*10 min \(from the profile\), 100 tool calls \(default\)/u);
    await second.locator('.worker-limits summary').click();
    const time = second.getByLabel('Time limit (minutes)');
    const calls = second.getByLabel('Tool calls');
    assert.equal(await time.inputValue(), '', 'a profile or default value is not the worker own');
    assert.equal(await time.getAttribute('placeholder'), '10');
    assert.equal(await calls.getAttribute('placeholder'), '100');
    await second.getByText('How long one run may take before it is stopped. Default 10, at most 60.').waitFor();
    await second.getByText('How many tool calls one run may make. Default 100.').waitFor();
    await time.fill('45');
    await calls.fill('250');
    await second.getByRole('button', { name: 'Save' }).click();
    await second.locator('.settings-status').getByText(/^Saved worker second\./u).waitFor();
    assert.deepEqual(configOf(rig).workers['second']?.['limits'], { timeoutMs: 2_700_000, maxToolCalls: 250 });
    await page.reload();
    await row(page, 'second').locator('.worker-limits summary').click();
    assert.equal(await row(page, 'second').getByLabel('Time limit (minutes)').inputValue(), '45');
    assert.equal(await row(page, 'second').getByLabel('Tool calls').inputValue(), '250');
    await row(page, 'second').getByLabel('Time limit (minutes)').fill('');
    await row(page, 'second').getByLabel('Tool calls').fill('');
    await row(page, 'second').getByRole('button', { name: 'Save' }).click();
    await row(page, 'second').locator('.settings-status').getByText(/^Saved worker second\./u).waitFor();
    assert.equal(Object.hasOwn(configOf(rig).workers['second'] ?? {}, 'limits'), false, 'the default applies again');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('refuses a time that is not whole minutes before the CLI, and shows the CLI refusal of a count next to its field', async () => {
    const { context, page } = await open(browser, rig);
    const second = row(page, 'second');
    await second.locator('.worker-limits summary').click();
    const time = second.getByLabel('Time limit (minutes)');
    await time.fill('1.5');
    await second.getByRole('button', { name: 'Save' }).click();
    const refusal = second.locator('.field-error:not([hidden])');
    await refusal.waitFor();
    assert.match(await refusal.innerText(), /Whole minutes from 1 to 60/u);
    assert.equal(await refusal.evaluate((node) => node.closest('.sfield')?.querySelector('input')?.id), 'worker-second-timeout-minutes');
    await time.fill('');
    await second.getByLabel('Tool calls').fill('10001');
    await second.getByRole('button', { name: 'Save' }).click();
    await second.locator('.field-error:not([hidden])').getByText(/--max-tool-calls must be a whole number from 1 to 10000/u).waitFor();
    assert.equal(await second.getByLabel('Tool calls').inputValue(), '10001', 'the typed value stays');
    assert.equal(Object.hasOwn(configOf(rig).workers['second'] ?? {}, 'limits'), false, 'nothing was written');
    await context.close();
  });

  it('shows the limits but cannot change them when the CLI has no limit flags', async () => {
    // Its own daemon: the support of a CLI is remembered for a while, and the other test makes this one look old.
    const flagless = await startRig(false);
    flagless.harness.stub.set({ replay: { 'worker set --help': 'handmade-worker-set-help-old.json' } });
    const { context, page } = await open(browser, flagless);
    const qwen = row(page, 'qwen');
    await qwen.waitFor();
    await qwen.locator('.worker-limits summary').click();
    assert.equal(await qwen.getByLabel('Time limit (minutes)').isDisabled(), true);
    assert.equal(await qwen.getByLabel('Tool calls').isDisabled(), true);
    assert.match(await qwen.locator('.worker-limits').innerText(), /no --timeout-ms and --max-tool-calls on `worker set`, so the run limits are shown but cannot be changed here/u);
    await context.close();
    await flagless.harness.close();
  });

  it('shows the workers read only, with one sentence about the upgrade, when the CLI is too old', async () => {
    old.harness.stub.set({ replay: { worker: 'handmade-worker-help-old.json' } });
    const { context, page } = await open(browser, old);
    const notice = page.locator('.worker-panel .settings-notice');
    await notice.waitFor();
    assert.match(await notice.innerText(), /has no `worker set, worker remove, worker default`, so the workers stay read only here: upgrade the CLI/u);
    await row(page, 'qwen').waitFor();
    assert.match(await row(page, 'qwen').locator('.worker-summary').innerText(), /Pi · local · qwen3-coder-30b · no profile/u);
    assert.equal(await page.locator('.worker-panel').getByRole('button', { name: /Save|Remove|Make default|Add worker/u }).count(), 0, 'no control is shown');
    assert.equal(await page.locator('.worker-panel input:visible, .worker-panel select:visible').count(), 0, 'no field is shown');
    await page.locator('.worker-panel').screenshot({ path: join(SHOTS, 'settings-workers-readonly-dark-desktop.png') });
    await context.close();
  });

  it('puts New profile at the top, creates a profile with sane defaults and the edited values, and selects it for the worker', async () => {
    const configDir = process.env['TINYSDD_CONFIG_DIR'] ?? '';
    const profilePath = join(configDir, 'profiles', 'tiny-local-v1.json');
    rmSync(profilePath, { force: true });
    const { context, page, problems } = await open(browser, rig);
    const third = row(page, 'third');
    await third.waitFor();
    await third.getByLabel('Profile').locator('option').first().waitFor({ state: 'attached' });
    const options = await third.getByLabel('Profile').locator('option').allTextContents();
    assert.equal(options[0], 'New profile…');
    await third.getByLabel('Profile').selectOption('__new__');
    const form = third.locator('.profile-form');
    await form.waitFor();
    assert.equal(await form.getByLabel('Route').inputValue(), 'tiny', 'the route starts with the worker model');
    assert.equal(await form.getByLabel('Max response tokens').inputValue(), '32768');
    assert.equal(await form.getByLabel('Context window (tokens)').inputValue(), '128000');
    assert.equal(await form.getByLabel('Parallel slots').inputValue(), '2');
    assert.equal(await form.getByLabel('Thinking level').inputValue(), 'medium');
    assert.equal(await form.getByLabel('Reasoning').isChecked(), true);
    await form.getByLabel('Max response tokens').fill('24576');
    await form.getByLabel('Thinking level').selectOption('low');
    await form.getByLabel('Reasoning').uncheck();
    await form.getByRole('button', { name: 'Create profile' }).click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(await third.getByLabel('Profile').inputValue(), 'tiny-local-v1');
    const parsed: unknown = JSON.parse(readFileSync(profilePath, 'utf8'));
    assert.ok(isRecord(parsed));
    const saved = parsed;
    assert.ok(isRecord(saved['model']) && isRecord(saved['runtime']) && isRecord(saved['responseBudget']) && isRecord(saved['limits']));
    assert.deepEqual(saved['model'], { route: 'tiny', contextWindow: 128000, parallel: 2 });
    assert.equal(saved['runtime']['thinking'], 'low');
    assert.equal(saved['runtime']['reasoning'], false);
    assert.deepEqual(saved['responseBudget'], { maxTokens: 24576 });
    assert.deepEqual(saved['limits'], { timeoutMs: 600000 });
    await third.locator('.worker-profile-line', { hasText: 'Will use profile tiny-local-v1, proposed' }).waitFor();
    await third.getByRole('button', { name: 'Save' }).click();
    await third.locator('.settings-status').getByText(/^Saved worker third\./u).waitFor();
    assert.equal(configOf(rig).workers['third']?.['profile'], 'tiny-local-v1');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('lists repository profiles from GitHub and installs the one the operator picks through the CLI before saving', async () => {
    const configDir = process.env['TINYSDD_CONFIG_DIR'] ?? '';
    const profilePath = join(configDir, 'profiles', 'remote-v1.json');
    rmSync(profilePath, { force: true });
    const remote = profile('remote-v1', 'qwen3-coder-30b', 'proposed');
    const pages: Record<string, unknown> = {
      'https://profiles.test/profiles': [{ name: 'remote-v1.json', download_url: 'https://profiles.test/remote-v1.json' }],
      'https://profiles.test/remote-v1.json': remote,
    };
    const remoteRig = await startRig(true, {
      profileCatalogUrl: 'https://profiles.test/profiles',
      profileCatalogFetch: (input) => {
        const body = pages[input];
        return Promise.resolve(body === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 }));
      },
    });
    try {
      writeFileSync(remoteRig.config, `${JSON.stringify(START, null, 2)}\n`);
      rmSync(remoteRig.launches, { recursive: true, force: true });
      await eventually(() => remoteRig.harness.hub.get('alpha')?.available === true, 20_000);
      const { context, page, problems } = await open(browser, remoteRig);
      const second = row(page, 'second');
      await second.getByLabel('Profile').selectOption('remote-v1');
      await second.locator('.worker-profile-line', { hasText: 'Will use profile remote-v1, proposed' }).waitFor();
      await second.getByRole('button', { name: 'Save' }).click();
      await second.locator('.settings-status').getByText(/^Saved worker second\./u).waitFor();
      assert.equal(configOf(remoteRig).workers['second']?.['profile'], 'remote-v1');
      const imported: unknown = JSON.parse(readFileSync(profilePath, 'utf8'));
      assert.ok(isRecord(imported));
      assert.equal(imported['id'], 'remote-v1');
      assert.deepEqual(problems, []);
      await context.close();
    } finally {
      await remoteRig.harness.close();
    }
  });

  it('looks right in both themes on a desktop and a phone', async () => {
    const directory = join(rig.launches, LAUNCH);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id: LAUNCH, taskId: 'one', worker: 'third', requestedAt: new Date().toISOString(), status: 'running', pid: process.pid }));
    for (const scheme of ['dark', 'light'] as const) {
      for (const [label, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        const { context, page } = await open(browser, rig, { size, scheme });
        await row(page, 'third').getByText(/A launch of this worker is running/u).waitFor();
        await pick(row(page, 'second'), null, 'twin-model');
        await row(page, 'second').locator('.worker-profile-line', { hasText: '2 profiles' }).waitFor();
        await row(page, 'second').getByRole('button', { name: 'Save' }).click();
        await row(page, 'second').locator('.field-error:not([hidden])').waitFor();
        await page.evaluate(() => {
          window.scrollTo(0, 0);
        });
        const box = await page.locator('.worker-panel').boundingBox();
        assert.ok(box !== null);
        await page.screenshot({ path: join(SHOTS, `settings-workers-${scheme}-${label}.png`), fullPage: true, clip: box });
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(sideways <= 0, `no sideways scroll on ${label} in ${scheme}`);
        await context.close();
      }
    }
  });
});
