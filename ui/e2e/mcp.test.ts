// The MCP card of the Settings page in a real Chromium: add the SearXNG preset, a command and a URL, switch the writer's
// access, check against a fake `pi mcp list --json`, fix an exposure, and remove with a confirmation inside the page.
// Pi's mcp.json and the daemon config live in temp folders; nothing real is touched. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { startHarness, type Harness } from '../dist/api/harness.js';
import { createFakeMcpPi, type FakeMcpPi } from '../dist/mcp/fake-mcp-pi.js';
import { isRecord } from '../dist/result.js';
import { makeTempDir } from '../dist/testing.js';
import { ENV_NAME, createSettingsRig } from './settings-rig.ts';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const SECRET_VARIABLE = 'topsecretvalue987';
const SECRET_HEADER = 'headersecret654';
const SEARX_ADDRESS = 'https://searx.example.internal';

interface Rig {
  readonly harness: Harness;
  readonly configFile: string;
  readonly mcpFile: string;
  readonly pi: FakeMcpPi;
}

function jsonOf(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(isRecord(parsed));
  return parsed;
}

function serversOf(file: string): Record<string, unknown> {
  const servers = jsonOf(file)['mcpServers'];
  assert.ok(isRecord(servers));
  return servers;
}

function allowedOf(configFile: string): unknown {
  const controller = jsonOf(configFile)['controller'];
  return isRecord(controller) ? controller['mcpServers'] : undefined;
}

async function startRig(): Promise<Rig> {
  const settingsRig = createSettingsRig();
  const agentDir = join(makeTempDir(), 'agent');
  const pi = createFakeMcpPi(makeTempDir());
  const harness = await startHarness({ projects: [{ name: 'alpha' }], server: { staticRoot: WEB_ROOT, piAgentDir: agentDir }, review: settingsRig.review, settings: settingsRig.settings });
  const configFile = settingsRig.configFile();
  const saved = jsonOf(configFile);
  const controller = saved['controller'];
  assert.ok(isRecord(controller));
  writeFileSync(configFile, JSON.stringify({ ...saved, controller: { ...controller, piBin: pi.path } }, null, 2));
  return { harness, configFile, mcpFile: join(agentDir, 'mcp.json'), pi };
}

function row(page: Page, name: string): ReturnType<Page['locator']> {
  return page.locator(`.mcp-row[data-name="${name}"]`);
}

describe('the MCP card in a browser', () => {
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

  it('adds, checks, allows, fixes and removes servers on the page, and never shows a secret', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1100 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const problems: string[] = [];
    const bodies: string[] = [];
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('dialog', (dialog) => {
      problems.push(`dialog: ${dialog.message()}`);
      void dialog.dismiss();
    });
    page.on('response', (response) => {
      if (response.url().includes('/api/')) {
        void response.text().then((text) => bodies.push(text), () => undefined);
      }
    });
    await page.goto(`http://127.0.0.1:${String(rig.harness.port)}/settings`);
    await page.getByLabel('Access key').fill(rig.harness.key);
    await page.getByRole('button', { name: 'Log in' }).click();
    const card = page.getByRole('region', { name: 'MCP SERVERS' });
    await card.waitFor();
    await card.getByText('What the writer can look up outside the project. Reviewers never get these.').waitFor();
    await card.getByText('No servers yet. Add one below.').waitFor();
    assert.equal(await page.getByLabel('MCP servers for the writer (web search)').count(), 0, 'the old text field is gone');

    // The preset asks only for the address.
    await card.getByRole('button', { name: 'Add server' }).click();
    await card.getByText('The SearXNG address is required.').waitFor();
    await card.getByLabel('SearXNG address').fill(SEARX_ADDRESS);
    await card.getByRole('button', { name: 'Add server' }).click();
    const searx = row(page, 'searxng');
    await searx.waitFor();
    await searx.getByText('Runs npx -y mcp-searxng@2.11.0').waitFor();
    await searx.getByText('Variables: SEARXNG_URL (values are not shown).').waitFor();
    assert.equal(await searx.getByLabel('The writer may use it').isChecked(), true);
    assert.ok(!(await searx.innerText()).includes('searx.example.internal'), 'the address is a value and stays hidden');
    assert.deepEqual(allowedOf(rig.configFile), ['searxng']);
    assert.deepEqual(serversOf(rig.mcpFile)['searxng'], { command: 'npx', args: ['-y', 'mcp-searxng@2.11.0'], env: { SEARXNG_URL: SEARX_ADDRESS }, description: 'Web search and page reading', exposure: 'direct' });

    // Check: Pi's answer, per server.
    rig.pi.report([{ name: 'searxng', state: 'connected', enabled: true, tools: ['searxng_web_search', 'web_url_read'] }]);
    await searx.getByRole('button', { name: 'Check' }).click();
    await searx.getByText('Connects. 2 tools: searxng_web_search, web_url_read.').waitFor();
    const call = rig.pi.lastCall();
    assert.ok(call !== undefined);
    assert.equal(call.argv.join(' '), 'mcp list --json');
    assert.ok(call.envKeys.includes(ENV_NAME), 'the passthrough variable reaches the check');
    assert.ok(!call.envKeys.includes('HOME') || call.envKeys.length < 12, 'the environment is restricted');

    // A command: variables are NAME=value lines; a wrong line names the field.
    await card.getByRole('button', { name: 'A command' }).click();
    await card.getByLabel('Name', { exact: true }).fill('tools');
    await card.getByLabel('Command line').fill('npx -y some-mcp-server');
    await card.getByLabel('Variables').fill('no equals sign');
    await card.getByRole('button', { name: 'Add server' }).click();
    await card.getByText(/^The variables: line 1 is not NAME=value/u).waitFor();
    await card.getByLabel('Variables').fill(`API_KEY=${SECRET_VARIABLE}`);
    await card.getByLabel('Description (optional)').fill('Some tools');
    await card.getByRole('button', { name: 'Add server' }).click();
    const tools = row(page, 'tools');
    await tools.waitFor();
    await tools.getByText('Variables: API_KEY (values are not shown).').waitFor();
    assert.equal(await tools.getByLabel('The writer may use it').isChecked(), false);
    await tools.getByLabel('The writer may use it').check();
    await page.waitForFunction(() => document.querySelector('.mcp-row[data-name="tools"] input[type="checkbox"]:not([disabled])') !== null);
    assert.deepEqual(allowedOf(rig.configFile), ['searxng', 'tools']);
    await tools.getByLabel('The writer may use it').uncheck();
    await page.waitForFunction(() => document.querySelector('.mcp-row[data-name="tools"] input[type="checkbox"]:not([disabled]):not(:checked)') !== null);
    assert.deepEqual(allowedOf(rig.configFile), ['searxng']);

    // A URL with a header; a name that exists is refused in a sentence.
    await card.getByRole('button', { name: 'A URL' }).click();
    await card.getByLabel('Name', { exact: true }).fill('tools');
    await card.getByLabel('URL', { exact: true }).fill('https://docs.example/mcp');
    await card.getByLabel('Headers').fill(`Authorization=Bearer ${SECRET_HEADER}`);
    await card.getByRole('button', { name: 'Add server' }).click();
    await card.getByText(/Not added\. A server named "tools" already exists/u).waitFor();
    await card.getByLabel('Name', { exact: true }).fill('docs');
    await card.getByRole('button', { name: 'Add server' }).click();
    const docs = row(page, 'docs');
    await docs.waitFor();
    await docs.getByText('Connects to https://docs.example/mcp').waitFor();
    await docs.getByText('Headers: Authorization (values are not shown).').waitFor();

    // An existing server whose exposure is not direct is listed with that fact and can be switched.
    writeFileSync(rig.mcpFile, JSON.stringify({ mcpServers: { ...serversOf(rig.mcpFile), slow: { command: 'x', exposure: 'codemode' } } }));
    await page.reload();
    const slow = row(page, 'slow');
    await slow.waitFor();
    await slow.getByText(/not reachable by the writer: the exposure is "codemode"/u).waitFor();
    await slow.getByRole('button', { name: 'Switch to direct' }).click();
    await slow.getByText(/not reachable/u).waitFor({ state: 'detached' });
    assert.deepEqual(serversOf(rig.mcpFile)['slow'], { command: 'x', exposure: 'direct' });

    // A failing server shows Pi's own words.
    rig.pi.report([{ name: 'docs', state: 'failed', enabled: true, tools: [], error: `connect ECONNREFUSED ${SECRET_HEADER}` }]);
    await docs.getByRole('button', { name: 'Check' }).click();
    await docs.getByText('Does not connect. connect ECONNREFUSED ***').waitFor();
    await slow.getByText('Pi did not report this server.').waitFor();
    await page.screenshot({ path: join(SHOTS, 'settings-mcp.png'), fullPage: true });

    // Remove asks inside the page, and "Keep it" keeps it.
    await slow.getByRole('button', { name: 'Remove' }).click();
    await slow.getByText(/Remove "slow" from Pi's mcp\.json/u).waitFor();
    await slow.getByRole('button', { name: 'Keep it' }).click();
    await slow.getByText(/Remove "slow" from/u).waitFor({ state: 'detached' });
    assert.ok('slow' in serversOf(rig.mcpFile));
    await slow.getByRole('button', { name: 'Remove' }).click();
    await slow.getByRole('button', { name: 'Yes, remove it' }).click();
    await slow.waitFor({ state: 'detached' });
    assert.ok(!('slow' in serversOf(rig.mcpFile)));
    await searx.getByRole('button', { name: 'Remove' }).click();
    await searx.getByRole('button', { name: 'Yes, remove it' }).click();
    await searx.waitFor({ state: 'detached' });
    assert.equal(allowedOf(rig.configFile), undefined, 'removing a server also takes it off the writer list');

    // No secret ever reached the page.
    const text = await page.locator('body').innerText();
    for (const secret of [SECRET_VARIABLE, SECRET_HEADER]) {
      assert.ok(!text.includes(secret), 'a secret is on the page');
      assert.ok(!bodies.some((body) => body.includes(secret)), 'a secret was in an API answer');
    }
    assert.deepEqual(problems, []);
    await context.close();
  });
});
