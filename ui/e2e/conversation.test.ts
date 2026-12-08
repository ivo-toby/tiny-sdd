// The conversation with the controlling agent in a real Chromium: a daemon with the fake Pi (no model), a temp project and the stub `tinysdd`.
// Run it with `npm run test:browser`. It is not part of `gate` because CI has no browser yet.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startConversationServer, type TestServer } from '../dist/conversations/test-server.js';

const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const SEEN_MS = 15_000;

async function openPage(browser: Browser, server: TestServer, size: { width: number; height: number }, scheme: 'light' | 'dark'): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const context = await browser.newContext({ viewport: size, colorScheme: scheme, reducedMotion: 'reduce' });
  await context.addInitScript((theme) => {
    window.localStorage.setItem('tsui-theme', theme);
  }, scheme);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console: ${message.text()}`);
    }
  });
  await page.goto(`http://127.0.0.1:${String(server.port)}/`);
  return { context, page, problems };
}

async function logIn(page: Page, key: string): Promise<void> {
  await page.getByLabel('Access key').fill(key);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('heading', { name: 'Projects' }).waitFor();
}

async function say(page: Page, text: string): Promise<void> {
  const input = page.getByLabel('Message to the controlling agent');
  await input.fill(text);
  await input.press('Enter');
}

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** The parts without a feature: where a conversation that belongs to no feature lives. */
async function openLoose(page: Page): Promise<void> {
  await page.goto(new URL('without-feature', page.url().replace(/\/?$/u, '/')).href);
  await page.getByRole('button', { name: /^Conversations without a feature/u }).click();
}

describe('the conversation in a browser', () => {
  let server: TestServer;
  let browser: Browser;

  before(async () => {
    server = await startConversationServer();
    mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch();
  });

  after(async () => {
    await browser.close();
    await server.close();
  });

  it('starts a conversation, streams text and a tinysdd tool call, steers, stops, joins from a second tab, and continues after a daemon restart', async () => {
    const { context, page, problems } = await openPage(browser, server, DESKTOP, 'light');
    await logIn(page, server.key);
    await page.locator('table.projects-table').getByRole('link', { name: 'alpha' }).click();
    await openLoose(page);
    await page.getByText('No conversations here yet.').waitFor();
    await page.getByRole('button', { name: 'New conversation' }).click();
    await page.waitForURL(/\/p\/alpha\/c\/c-[0-9a-f]{12}$/u);
    const conversationUrl = page.url();
    await page.getByText('Connected').waitFor();

    await say(page, 'hello');
    await page.locator('.msg-user', { hasText: 'hello' }).waitFor();
    await page.locator('.msg-agent', { hasText: 'Hello, you said: hello' }).waitFor();
    await page.getByText('Agent is idle').waitFor();

    await say(page, 'use the tool');
    const call = page.locator('.msg-tool.is-tinysdd');
    await call.waitFor();
    assert.match(await call.innerText(), /tinysdd task add --json/u);
    await page.locator('.msg-reasoning summary').first().waitFor();
    assert.equal(await call.locator('details').evaluate((node) => (node instanceof HTMLDetailsElement ? node.open : null)), false, 'tool calls are collapsed');
    await call.locator('summary').click();
    await call.getByText('ok: 3 tasks registered').waitFor();
    await page.locator('.msg-agent', { hasText: 'Done: registered 3 tasks.' }).waitFor();
    await page.getByText('Agent is idle').waitFor();

    await say(page, 'slow work');
    await page.getByText('Agent is working').waitFor();
    await page.getByRole('button', { name: 'Steer' }).waitFor();
    await page.getByRole('button', { name: 'Stop' }).waitFor();
    await page.getByLabel('Message to the controlling agent').fill('change course');
    await page.getByRole('button', { name: 'Steer' }).click();
    await page.locator('.msg-agent', { hasText: 'steered: change course' }).waitFor();
    await page.getByText('Agent is idle').waitFor();

    await say(page, 'slow forever');
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByText('Agent is idle').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Stop' }).isVisible(), false);
    assert.ok((await sidewaysScroll(page)) <= 0);
    await page.screenshot({ path: join(SHOTS, 'conversation-light-desktop.png'), fullPage: true });

    const second = await context.newPage();
    await second.goto(conversationUrl);
    await second.locator('.msg-agent', { hasText: 'Done: registered 3 tasks.' }).waitFor();
    await say(page, 'hello twice');
    await second.locator('.msg-agent', { hasText: 'Hello, you said: hello twice' }).waitFor();
    await second.close();

    await server.close();
    await page.getByText('Reconnecting…').waitFor({ timeout: SEEN_MS });
    server = await startConversationServer({ root: server.root, port: server.port });
    // Sessions live in the daemon's memory, so the open page has to log in again after a restart.
    await page.getByLabel('Access key').waitFor({ timeout: SEEN_MS });
    problems.splice(0); // the browser logs the 401 of the stream itself
    await page.getByLabel('Access key').fill(server.key);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.getByText('Connected').waitFor({ timeout: SEEN_MS });
    await page.locator('.msg-agent', { hasText: 'Hello, you said: hello twice' }).waitFor();
    assert.ok((await page.locator('.msg-user').count()) >= 5, 'the history came back through the agent');
    await say(page, 'after the restart');
    await page.locator('.msg-agent', { hasText: 'Hello, you said: after the restart' }).waitFor();

    await page.getByRole('link', { name: /← Without a feature/u }).click();
    await page.getByRole('heading', { level: 1, name: 'Without a feature' }).waitFor();
    await page.locator('.conv-list').getByRole('link', { name: 'hello' }).waitFor();
    assert.deepEqual(problems, [], 'no console error, page error or CSP violation');
    await context.close();
  });

  it('fits a phone in the dark theme, and deletes a conversation', async () => {
    const { context, page, problems } = await openPage(browser, server, PHONE, 'dark');
    await logIn(page, server.key);
    await page.goto(`http://127.0.0.1:${String(server.port)}/p/alpha/without-feature`);
    await page.getByRole('button', { name: /^Conversations without a feature/u }).click();
    await page.locator('.conv-list').getByRole('link', { name: 'hello' }).click();
    await page.locator('.msg-agent').first().waitFor();
    assert.ok((await sidewaysScroll(page)) <= 0, 'the conversation does not scroll sideways on a phone');
    await page.screenshot({ path: join(SHOTS, 'conversation-dark-phone.png'), fullPage: true });
    await page.getByRole('button', { name: 'Delete conversation' }).click();
    await page.getByRole('button', { name: /Click again/u }).click();
    await page.getByRole('heading', { level: 1, name: 'Without a feature' }).waitFor();
    await page.getByText('No conversations here yet.').waitFor();
    assert.deepEqual(problems, []);
    await context.close();
  });

  it('says which config key is missing when no controller is configured', async () => {
    const bare = await startConversationServer({ controlled: false });
    const { context, page } = await openPage(browser, bare, DESKTOP, 'light');
    await logIn(page, bare.key);
    await page.locator('table.projects-table').getByRole('link', { name: 'alpha' }).click();
    await openLoose(page);
    await page.getByRole('button', { name: 'New conversation' }).click();
    await page.getByText(/controller\.provider/u).waitFor();
    await page.getByText('CONTROLLER_NOT_CONFIGURED').waitFor();
    assert.match(page.url(), /\/p\/alpha\/without-feature$/u);
    await context.close();
    await bare.close();
  });
});
