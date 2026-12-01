// One end-to-end test of the page in a real Chromium: a daemon on an ephemeral port, a temp project built
// from the recorded fixtures plus a few tasks of its own, and the stub `tinysdd` binary.
// Run it with `npm run test:browser`. It is not part of `gate` because CI has no browser yet.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { makeTempDir } from '../dist/testing.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const ISO_MINUTES_AGO = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

interface TaskSpec {
  readonly id: string;
  readonly status: string;
  readonly order: number;
  readonly dependsOn?: string[];
  readonly blockedBy?: string[];
  readonly dependents?: string[];
  readonly extra?: Record<string, unknown>;
}

function envelope(tasks: readonly TaskSpec[], next: { action: string; taskId: string } | null): string {
  const list = tasks.map((spec) => ({
    id: spec.id,
    feature: 'feat-one',
    brief: `briefs/${spec.id}.md`,
    checks: `briefs/${spec.id}.checks.json`,
    dependsOn: spec.dependsOn ?? [],
    allow: ['src/a.ts', 'tests/a.test.mjs'],
    protect: ['src/core.ts'],
    status: spec.status,
    blockedBy: spec.blockedBy ?? [],
    order: spec.order,
    dependents: spec.dependents ?? [],
    ...spec.extra,
  }));
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks: list, next } });
}

const APPROVAL = { by: 'ivo', reason: 'brief matches the spec', approvedAt: '2026-12-01T09:30:00.000Z', current: true };

const BEFORE = envelope(
  [
    { id: 'T-001', status: 'accepted', order: 1, dependents: ['T-004'], extra: { approval: APPROVAL, review: { verdict: 'accepted', by: 'ivo', reviewedAt: '2026-12-01T09:50:00.000Z', current: true } } },
    { id: 'T-002', status: 'ready', order: 2, extra: { approval: APPROVAL, worker: 'qwen' } },
    { id: 'T-003', status: 'pending_approval', order: 3, dependents: ['T-004'] },
    { id: 'T-004', status: 'blocked', order: 4, dependsOn: ['T-001', 'T-003'], blockedBy: ['T-003'] },
  ],
  null,
);

const AFTER = envelope(
  [
    { id: 'T-001', status: 'accepted', order: 1, dependents: ['T-004'], extra: { approval: APPROVAL, review: { verdict: 'accepted', by: 'ivo', reviewedAt: '2026-12-01T09:50:00.000Z', current: true } } },
    { id: 'T-002', status: 'ready', order: 2, extra: { approval: APPROVAL, worker: 'qwen', applied: { runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234', appliedAt: '2026-12-01T10:06:00.000Z', files: 2 } } },
    { id: 'T-003', status: 'pending_approval', order: 3, dependents: ['T-004'] },
    { id: 'T-004', status: 'blocked', order: 4, dependsOn: ['T-001', 'T-003'], blockedBy: ['T-003'] },
  ],
  null,
);

function writeBriefs(project: string): void {
  mkdirSync(join(project, 'briefs'), { recursive: true });
  for (const id of ['T-001', 'T-002', 'T-003', 'T-004']) {
    const lines = [`# Task ${id}: validate reservations`, '', ...Array.from({ length: 60 }, (_, index) => `Line ${String(index + 1)}: the worker must keep the public API stable and add a test for it.`)];
    writeFileSync(join(project, 'briefs', `${id}.md`), `${lines.join('\n')}\n`);
    const checks = { schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'unit', argv: ['node', '--test', 'tests/a.test.mjs'], timeoutMs: 60000 }, { id: 'typecheck', argv: ['node', 'scripts/typecheck.mjs'] }] };
    writeFileSync(join(project, 'briefs', `${id}.checks.json`), JSON.stringify(checks));
  }
}

function startLaunch(project: string): string {
  const id = `launch-${randomUUID()}`;
  const directory = join(project, '.tinysdd', 'launches', id);
  mkdirSync(directory, { recursive: true });
  const request = { schemaVersion: 1, id, taskId: 'T-002', worker: 'qwen', workerSource: 'default', requestedAt: ISO_MINUTES_AGO(4), status: 'running', pid: process.pid };
  writeFileSync(join(directory, 'request.json'), JSON.stringify(request));
  return directory;
}

async function openPage(browser: Browser, harness: Harness, options: { width: number; height: number; scheme: 'light' | 'dark' }): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const context = await browser.newContext({ viewport: { width: options.width, height: options.height }, colorScheme: options.scheme, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console: ${message.text()}`);
    }
  });
  await page.goto(`http://127.0.0.1:${String(harness.port)}/`);
  return { context, page, problems };
}

async function logIn(page: Page, key: string): Promise<void> {
  await page.getByLabel('Access key').fill(key);
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('heading', { name: 'Projects' }).waitFor();
}

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

describe('the page in a browser', () => {
  let harness: Harness;
  let browser: Browser;
  let launchDirectory = '';
  let fixtureDirectory = '';
  const shots: string[] = [];

  before(async () => {
    fixtureDirectory = makeTempDir();
    writeFileSync(join(fixtureDirectory, 'before.json'), BEFORE);
    writeFileSync(join(fixtureDirectory, 'after.json'), AFTER);
    harness = await startHarness({ projects: [{ name: 'alpha' }, { name: 'bare', initialised: false }], next: join(fixtureDirectory, 'before.json'), server: { staticRoot: WEB_ROOT } });
    const project = harness.projectPath('alpha');
    writeBriefs(project);
    launchDirectory = startLaunch(project);
    await eventually(() => {
      const found = harness.hub.get('alpha');
      return found?.available === true && found.state.snapshot().launches.some((launch) => launch.state === 'running');
    });
    mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch();
  });

  after(async () => {
    await browser.close();
    await harness.close();
    for (const shot of shots) {
      process.stdout.write(`screenshot: ${shot}\n`);
    }
  });

  async function shoot(page: Page, name: string, scheme: string, size: string): Promise<void> {
    const path = join(SHOTS, `${name}-${scheme}-${size}.png`);
    await page.screenshot({ path, fullPage: true });
    shots.push(path);
  }

  it('logs in, shows what waits, follows a change without a reload, opens a task, and fits a phone in both themes', async () => {
    await desktopFlow();
    await phoneFlow();
    await darkDesktopShots();
  });

  async function desktopFlow(): Promise<void> {
    const { context, page, problems } = await openPage(browser, harness, { ...DESKTOP, scheme: 'light' });
    await page.getByLabel('Access key').waitFor();
    await shoot(page, 'login', 'light', 'desktop');

    await page.getByLabel('Access key').fill('not-the-key');
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.getByText('That access key is not correct.').waitFor();
    problems.splice(0); // the browser logs the 401 of the wrong key itself
    await logIn(page, harness.key);

    const list = page.locator('table.projects-table');
    await list.getByRole('link', { name: 'alpha' }).waitFor();
    assert.match(await list.innerText(), /unavailable/, 'the project that cannot be read says so');
    assert.match(await list.innerText(), /tinysdd --project .*bare init/, 'and shows the command that fixes it');
    await page.locator('tr', { hasText: 'alpha' }).getByText('waits for you').waitFor();
    await shoot(page, 'projects', 'light', 'desktop');

    await list.getByRole('link', { name: 'alpha' }).click();
    await page.waitForURL('**/p/alpha');
    const turn = page.locator('.turn');
    assert.equal(await turn.getAttribute('aria-live'), 'polite');
    await turn.getByText('Approve task T-003').waitFor();
    assert.match(await turn.innerText(), /tinysdd --project .* task approve --id T-003 --by <you> --reason "<why>"/);
    const rows = page.locator('table.task-table tbody tr');
    assert.equal(await rows.count(), 4);
    const running = page.locator('tr', { hasText: 'T-002' });
    await running.locator('.pill-running').waitFor();
    const firstTick = await running.locator('.elapsed').innerText();
    await page.waitForFunction((before) => document.querySelector('tr .elapsed')?.textContent !== before, firstTick);
    await shoot(page, 'overview', 'light', 'desktop');

    // Keyboard: the table has one tab stop; the arrow keys move between rows.
    const links = page.locator('table.task-table a.task-link');
    await links.first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-key')), 'T-002');

    // A task changes status in the project; the page follows without a reload.
    await page.evaluate(() => Reflect.set(globalThis, 'noReload', 1));
    harness.stub.set({ replay: { next: join(fixtureDirectory, 'after.json') } });
    writeFileSync(join(launchDirectory, 'result.json'), JSON.stringify({ ok: true, data: { schemaVersion: 1, runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234', taskId: 'T-002', outcome: 'completed', changedPaths: [], scopeViolations: [] } }));
    touchTasks(harness.projectPath('alpha'), 1);
    await turn.getByText('Review the applied run of T-002').waitFor({ timeout: 15_000 });
    await running.getByText('waits for you').waitFor();
    assert.equal(await running.locator('.pill-running').count(), 0, 'T-002 no longer shows as running');
    assert.equal(await page.evaluate(() => {
      const marker: unknown = Reflect.get(globalThis, 'noReload');
      return marker;
    }), 1, 'the page did not reload');
    assert.match(await turn.innerText(), /task review --id T-002 --verdict <accepted\|revision\|blocked> --evidence <path> --by <you>/);

    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    await page.waitForURL('**/p/alpha/t/T-002');
    const detail = page.locator('aside.detail');
    await detail.getByText('Line 1: the worker must keep').waitFor();
    await detail.getByRole('button', { name: /Show all/ }).waitFor();
    await detail.getByText('src/core.ts').waitFor();
    await detail.getByText('typecheck', { exact: true }).waitFor();
    await detail.getByText('brief matches the spec').waitFor();
    await detail.getByText('worker-2026-12-01T10-00-05-000Z-abcd1234').first().waitFor();
    await shoot(page, 'task', 'light', 'desktop');
    await detail.getByRole('button', { name: /Show all/ }).click();
    await detail.getByText('Line 60: the worker must keep').waitFor();

    assert.deepEqual(problems, [], 'no console error, page error or CSP violation');
    await context.close();
  }

  async function phoneFlow(): Promise<void> {
    for (const scheme of ['light', 'dark'] as const) {
      const { context, page, problems } = await openPage(browser, harness, { ...PHONE, scheme });
      await page.getByLabel('Access key').waitFor();
      await shoot(page, 'login', scheme, 'phone');
      assert.ok((await sidewaysScroll(page)) <= 0, 'login does not scroll sideways');
      await logIn(page, harness.key);
      await page.locator('table.projects-table').getByRole('link', { name: 'alpha' }).waitFor();
      await shoot(page, 'projects', scheme, 'phone');
      assert.ok((await sidewaysScroll(page)) <= 0, 'the project list does not scroll sideways');
      await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha`);
      await page.locator('.turn').getByText('Approve task T-003').waitFor();
      await shoot(page, 'overview', scheme, 'phone');
      assert.ok((await sidewaysScroll(page)) <= 0, 'the overview does not scroll sideways');
      await page.locator('a.task-link', { hasText: 'T-002' }).click();
      await page.waitForURL('**/p/alpha/t/T-002');
      await page.locator('aside.detail').getByText('Line 1: the worker must keep').waitFor();
      await shoot(page, 'task', scheme, 'phone');
      assert.ok((await sidewaysScroll(page)) <= 0, 'the task view does not scroll sideways');
      assert.deepEqual(problems, []);
      await context.close();
    }
  }

  async function darkDesktopShots(): Promise<void> {
    const { context, page } = await openPage(browser, harness, { ...DESKTOP, scheme: 'dark' });
    await shoot(page, 'login', 'dark', 'desktop');
    await logIn(page, harness.key);
    await shoot(page, 'projects', 'dark', 'desktop');
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/t/T-002`);
    await page.locator('aside.detail').getByText('Line 1: the worker must keep').waitFor();
    await shoot(page, 'task', 'dark', 'desktop');
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha`);
    await page.locator('.turn').getByText('Review the applied run of T-002').waitFor();
    await shoot(page, 'overview', 'dark', 'desktop');
    await context.close();
  }
});
