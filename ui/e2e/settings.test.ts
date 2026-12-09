// The settings view in a real Chromium: the daemon with a real settings service (a config file and projects.json in a temp
// folder), Pi's model list from a models.json, and the live review config the status line and inbox read.
// Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startHarness, type Harness } from '../dist/api/harness.js';
import { isRecord } from '../dist/result.js';
import { makeTempDir } from '../dist/testing.js';
import { CONFIG_KEY, ENV_NAME, ENV_VALUE, createSettingsRig } from './settings-rig.ts';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const MODELS = { providers: { titan: { models: [{ id: 'qwen3-coder-30b' }, { id: 'gemma4-26b' }] }, local: { models: [{ id: 'tiny' }] } } };
const SAVED = /^Saved\./u;

interface Rig {
  readonly harness: Harness;
  readonly configFile: string;
}

function jsonOf(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(isRecord(parsed));
  return parsed;
}

async function startRig(): Promise<Rig> {
  const settingsRig = createSettingsRig();
  const piDir = join(makeTempDir(), 'pi');
  mkdirSync(piDir, { recursive: true });
  writeFileSync(join(piDir, 'models.json'), JSON.stringify(MODELS));
  const harness = await startHarness({ projects: [{ name: 'alpha', withRun: true }], server: { staticRoot: WEB_ROOT, piAgentDir: piDir }, review: settingsRig.review, settings: settingsRig.settings });
  return { harness, configFile: settingsRig.configFile() };
}

async function open(browser: Browser, rig: Rig, options: { size?: { width: number; height: number }; scheme?: 'light' | 'dark'; path: string }): Promise<{ context: BrowserContext; page: Page; problems: string[]; bodies: string[] }> {
  const context = await browser.newContext({ viewport: options.size ?? DESKTOP, colorScheme: options.scheme ?? 'dark', reducedMotion: 'reduce' });
  await context.addInitScript((theme) => {
    window.localStorage.setItem('tsui-theme', theme);
  }, options.scheme ?? 'dark');
  const page = await context.newPage();
  const problems: string[] = [];
  const bodies: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console: ${message.text()} ${message.location().url}`);
    }
  });
  page.on('response', (response) => {
    if (response.url().includes('/api/')) {
      void response.text().then((text) => bodies.push(text), () => undefined);
    }
  });
  await page.goto(`http://127.0.0.1:${String(rig.harness.port)}${options.path}`);
  await page.getByLabel('Access key').fill(rig.harness.key);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('heading', { level: 1, name: /Settings|Inbox|Projects/u }).waitFor();
  return { context, page, problems, bodies };
}

/** The registry entry of the project, as projects.json holds it. */
function alphaEntry(rig: Rig): Record<string, unknown> {
  const projects: unknown = jsonOf(join(rig.harness.dataDir, 'projects.json'))['projects'];
  const list: unknown[] = Array.isArray(projects) ? projects : [];
  const entry = list.find((item) => isRecord(item) && item['id'] === 'alpha');
  assert.ok(isRecord(entry));
  return entry;
}

function statusLine(page: Page): ReturnType<Page['locator']> {
  return page.locator('footer.statusline');
}

/** The form of the scope that is shown; the other one is in the page too, hidden. */
function shown(page: Page): ReturnType<Page['locator']> {
  return page.locator('.settings-slot:not([hidden])');
}

function threshold(page: Page, name: string | RegExp): ReturnType<Page['locator']> {
  return shown(page).locator('.seg-group').getByRole('button', { name });
}

describe('the settings view in a browser', () => {
  let rig: Rig;
  let browser: Browser;

  before(async () => {
    rig = await startRig();
    browser = await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
  });

  after(async () => {
    await browser.close();
    await rig.harness.close();
  });

  it('changes the threshold and a model in both scopes, says what is live, and shows the saved values after a reload', async () => {
    const { context, page, problems } = await open(browser, rig, { path: '/p/alpha/settings' });
    await page.getByRole('button', { name: 'alpha' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'alpha' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.getByRole('button', { name: 'all projects' }).getAttribute('aria-pressed'), 'false');
    assert.equal(await page.getByRole('region', { name: 'This daemon' }).count(), 0, 'the daemon section is global only');

    // All projects: the defaults.
    await page.getByRole('button', { name: 'all projects' }).click();
    const save = shown(page).getByRole('button', { name: 'Save' });
    assert.equal(await save.isDisabled(), true, 'nothing changed yet');
    await threshold(page, 'P0').click();
    assert.equal(await threshold(page, 'P0').getAttribute('aria-pressed'), 'true');
    const controller = shown(page).getByRole('group', { name: 'Controller' });
    await controller.getByLabel('Provider').selectOption('titan');
    await controller.getByLabel('Model').selectOption('qwen3-coder-30b');
    await shown(page).getByLabel('Most rounds').fill('4');
    await shown(page).getByLabel('Start after every worker run').check();
    await save.click();
    const status = shown(page).locator('.settings-savebar .settings-status');
    await status.getByText(SAVED).waitFor();
    assert.match(await status.innerText(), /Live now .*Review threshold.*Controller provider|Live now .*Controller model/u);
    assert.doesNotMatch(await status.innerText(), /Needs a restart/u);
    const onDisk = jsonOf(rig.configFile);
    assert.deepEqual(onDisk['review'], { operator: 'ivo', threshold: 'P0', maxRounds: 4, enabled: true });
    assert.deepEqual(onDisk['controller'], { envPassthrough: [ENV_NAME], provider: 'titan', model: 'qwen3-coder-30b' });
    assert.equal(onDisk['accessKey'], CONFIG_KEY, 'the access key stays as it was');

    // A change that needs a restart says so, and the daemon section carries the badge.
    await shown(page).getByLabel('Port').fill('4900');
    await save.click();
    await status.getByText(/Needs a restart of the daemon: Port\./u).waitFor();
    await page.getByText(/Saved but not in use yet.*Port/u).waitFor();
    assert.ok((await page.locator('.restart-badge').count()) >= 2);
    assert.equal(jsonOf(rig.configFile)['port'], 4900);

    // The project: its own threshold, which the status line follows without a reload.
    await page.getByRole('button', { name: 'alpha' }).click();
    await threshold(page, 'P3').click();
    const reviewer = shown(page).getByRole('group', { name: 'Reviewer', exact: true });
    await reviewer.getByLabel('Provider').selectOption('local');
    await reviewer.getByLabel('Model').selectOption('tiny');
    await save.click();
    await status.getByText(/Live now .*Review threshold/u).waitFor();
    assert.doesNotMatch(await status.innerText(), /Needs a restart/u, 'a project override is always live');
    await statusLine(page).getByText('review loop on · ≥ P3 · max 4').waitFor();
    const entry = alphaEntry(rig);
    assert.deepEqual(entry['review'], { threshold: 'P3' });
    assert.deepEqual(entry['reviewer'], { provider: 'local', model: 'tiny' });

    // Clearing the override sends null: the project follows the default again.
    await threshold(page, /^default \(P0\)/u).click();
    await reviewer.getByLabel('Provider').selectOption('');
    await save.click();
    await statusLine(page).getByText('review loop on · ≥ P0 · max 4').waitFor();
    const after = alphaEntry(rig);
    assert.equal(isRecord(after['review']) ? after['review']['threshold'] : undefined, undefined, 'the override is gone');
    assert.deepEqual(after['reviewer'], {}, 'no provider means the list of models is gone, so the model went with it');

    // A reload shows what was saved, in both scopes.
    await page.reload();
    await page.getByRole('button', { name: 'all projects' }).click();
    assert.equal(await threshold(page, 'P0').getAttribute('aria-pressed'), 'true');
    assert.equal(await shown(page).getByRole('group', { name: 'Controller' }).getByLabel('Model').inputValue(), 'qwen3-coder-30b');
    assert.equal(await shown(page).getByLabel('Port').inputValue(), '4900');
    assert.equal(await shown(page).getByLabel('Most rounds').inputValue(), '4');
    await page.getByRole('button', { name: 'alpha' }).click();
    assert.equal(await threshold(page, /^default \(P0\)/u).getAttribute('aria-pressed'), 'true');
    assert.equal(await shown(page).getByRole('group', { name: 'Reviewer', exact: true }).getByLabel('Model').inputValue(), '');
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('shows a refusal next to its field and keeps what was typed', async () => {
    const { context, page, problems } = await open(browser, rig, { path: '/settings' });
    await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
    const rounds = shown(page).getByLabel('Most rounds');
    await rounds.fill('99');
    await shown(page).getByRole('button', { name: 'Save' }).click();
    const refusal = page.locator('.field-error:not([hidden])', { hasText: 'review.maxRounds' });
    await refusal.waitFor();
    assert.equal(await rounds.getAttribute('aria-invalid'), 'true');
    assert.equal(await rounds.inputValue(), '99', 'the typed value stays');
    await rounds.fill('4');
    await shown(page).getByLabel('Host').fill('');
    await shown(page).getByRole('button', { name: 'Save' }).click();
    await page.locator('.field-error:not([hidden])', { hasText: 'host' }).waitFor();
    await rounds.fill('5');
    assert.equal(await page.locator('.field-error:not([hidden])').count(), 0, 'an edit clears the marks');
    await shown(page).getByRole('button', { name: 'Discard' }).click();
    assert.equal(await shown(page).getByLabel('Most rounds').inputValue(), '4', 'discard goes back to the saved value');
    assert.equal(await shown(page).getByLabel('Host').inputValue(), '127.0.0.1');
    assert.equal(problems.filter((line) => !line.includes('status of 400')).length, 0, problems.join('\n'));
    await context.close();
  });

  it('keeps unsaved changes when the page redraws around them', async () => {
    const { context, page } = await open(browser, rig, { path: '/p/alpha/settings' });
    const operator = shown(page).getByLabel('Operator name on verdicts');
    await operator.fill('zed');
    await page.getByRole('button', { name: 'all projects' }).click();
    await shown(page).getByLabel('Host').fill('127.0.0.2');
    await page.getByRole('button', { name: 'alpha' }).click();
    await shown(page).locator('.settings-savebar').evaluate((form) => {
      form.setAttribute('data-same-form', '1');
    });
    // The page redraws: the theme button redraws everything, and a route change reads the project and the list again.
    const reads = Promise.all([page.waitForResponse((reply) => reply.url().endsWith('/api/projects/alpha')), page.waitForResponse((reply) => reply.url().endsWith('/api/projects'))]);
    await page.locator('.topbar').getByRole('button', { name: /theme/u }).click();
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await Promise.all((await reads).map((reply) => reply.finished()));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('form[data-same-form]').count(), 1, 'the form was not rebuilt');
    assert.equal(await operator.inputValue(), 'zed');
    await page.getByRole('button', { name: 'all projects' }).click();
    assert.equal(await shown(page).getByLabel('Host').inputValue(), '127.0.0.2', 'the other scope keeps its text too');
    await context.close();
  });

  it('is reachable from the project list without a project, and never shows the access key', async () => {
    const { context, page, bodies } = await open(browser, rig, { path: '/' });
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.waitForURL('**/settings');
    await page.getByRole('region', { name: 'This daemon' }).waitFor();
    assert.equal(await page.locator('.scope-switch').count(), 0, 'no scope switch without a project');
    await shown(page).getByRole('group', { name: 'Controller' }).getByText('Advanced').click();
    await shown(page).getByLabel('Environment variables for the controller').waitFor();
    assert.equal(await shown(page).getByLabel('Environment variables for the controller').inputValue(), ENV_NAME);
    for (const path of ['/settings', '/p/alpha/settings']) {
      await page.goto(`http://127.0.0.1:${String(rig.harness.port)}${path}`);
      await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
      await shown(page).getByLabel('Most rounds').waitFor();
      const html = await page.content();
      const text = await page.evaluate(() => document.body.innerText);
      const fields = await page.evaluate(() => [...document.querySelectorAll('input, textarea, select')].map((node) => (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement ? node.value : '')).join('\n'));
      for (const secret of [CONFIG_KEY, rig.harness.key, ENV_VALUE]) {
        assert.equal(html.includes(secret), false, 'the page has no secret');
        assert.equal(text.includes(secret), false);
        assert.equal(fields.includes(secret), false);
      }
    }
    assert.ok(bodies.some((body) => body.includes('"restartPending"')), 'the settings answers were read');
    for (const body of bodies) {
      for (const secret of [CONFIG_KEY, ENV_VALUE]) {
        assert.equal(body.includes(secret), false, 'no answer carries a secret');
      }
    }
    await context.close();
  });

  it('looks right in both themes on a desktop and a phone', async () => {
    for (const scheme of ['dark', 'light'] as const) {
      for (const [label, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        const project = await open(browser, rig, { path: '/p/alpha/settings', size, scheme });
        await shown(project.page).getByLabel('Most rounds').waitFor();
        await project.page.getByRole('region', { name: 'Workers' }).waitFor();
        await project.page.screenshot({ path: join(SHOTS, `settings-project-${scheme}-${label}.png`), fullPage: true });
        await assertNoSideways(project.page, `the project page on ${label} in ${scheme}`);
        await project.context.close();

        const { context, page } = await open(browser, rig, { path: '/settings', size, scheme });
        await shown(page).getByLabel('Port').waitFor();
        await page.getByRole('region', { name: 'What the writer may look up' }).waitFor();
        await page.screenshot({ path: join(SHOTS, `settings-global-${scheme}-${label}.png`), fullPage: true });
        await assertNoSideways(page, `the global page on ${label} in ${scheme}`);
        await context.close();
      }
    }
  });

  it('orders the groups by what the operator sets and ends the form with one Save bar', async () => {
    const { context, page } = await open(browser, rig, { path: '/settings', size: PHONE });
    await page.getByRole('region', { name: 'This daemon' }).waitFor();
    const titles = await page.locator('.settings-slot:not([hidden]) .settings-group-title').allInnerTexts();
    assert.deepEqual(titles, ['Who writes and who checks', 'What the writer may look up', 'Rules', 'This daemon']);
    assert.equal(await page.getByText('The list of Pi models could not be read').count(), 0);
    assert.equal(await page.getByText('The lists come from Pi.').count(), 1, 'the model source is said once');
    await page.evaluate(() => { window.scrollTo(0, document.body.scrollHeight); });
    const daemon = await page.getByRole('region', { name: 'This daemon' }).boundingBox();
    const bar = await shown(page).locator('.settings-savebar').boundingBox();
    assert.ok(daemon !== null && bar !== null);
    assert.ok(bar.y >= daemon.y + daemon.height - 1, 'the Save bar does not cover the last group');
    await page.getByRole('group', { name: 'Controller' }).getByText('Advanced').click();
    await page.screenshot({ path: join(SHOTS, 'settings-global-advanced-phone.png'), fullPage: true });
    await context.close();
  });
});

async function assertNoSideways(page: Page, where: string): Promise<void> {
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(sideways <= 0, `no sideways scroll on ${where}`);
}
