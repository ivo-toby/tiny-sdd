// The reading side of the page in a real Chromium: the task panel as a dialog, the rendered brief, the help
// texts, the Copy button without a clipboard API, breadcrumbs with history, and the worker choice from Pi's list.
// Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { makeProjectDir } from '../dist/projects/fixtures.js';
import { makeTempDir } from '../dist/testing.js';
import { finishRun, readStep, startRun } from '../dist/tinysdd/run-fixtures.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const RUN = 'worker-2026-12-01T11-00-05-000Z-beef5678';
const LAUNCH = 'launch-44444444-4444-4444-4444-444444444444';
const APPROVAL = { by: 'ivo', reason: 'brief matches the spec', approvedAt: '2026-12-01T09:30:00.000Z', current: true };

const BRIEF = `# Task T-002: validate reservations

The worker must keep the public API **stable** and add a test for it. See [the spec](docs/spec.md) and [the issue](https://example.test/issues/1).

## Requirements

1. Reject a reservation whose \`end\` is before its \`start\`.
2. Keep \`reserve()\` backwards compatible:
   - same argument order
   - same error codes
3. Add a test in \`tests/a.test.mjs\`.

## Fields

| Field | Type | Rule |
|---|---|---|
| start | ISO date | required |
| end | ISO date | required, after start |
| note | text | optional, at most 200 characters, shown on the reservation list and in the confirmation mail |

> Do not touch \`src/core.ts\`; it is protected.

\`\`\`ts
export function reserve(start: Date, end: Date): Reservation {
  if (end <= start) throw new RangeError('end must be after start');
  return { start, end };
}
\`\`\`

[not a link](javascript:alert(1)) and <script>window.pwned = 1</script>

![flow diagram](img/flow.png)
`;

function envelope(): string {
  const noDependents: string[] = [];
  const base = { feature: 'feat-one', allow: ['src/a.ts'], protect: ['src/core.ts'], dependents: noDependents };
  const tasks = [
    { id: 'T-001', ...base, brief: 'briefs/T-001.md', dependsOn: [], status: 'accepted', blockedBy: [], order: 1, approval: APPROVAL },
    { id: 'T-002', ...base, brief: 'briefs/T-002.md', checks: 'briefs/T-002.checks.json', dependsOn: [], status: 'ready', blockedBy: [], order: 2, approval: APPROVAL, worker: 'qwen', applied: { runId: RUN, appliedAt: '2026-12-01T10:06:00.000Z', files: 2 } },
    { id: 'T-003', ...base, brief: 'briefs/T-003.md', dependsOn: [], status: 'pending_approval', blockedBy: [], order: 3 },
  ];
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks, next: null } });
}

function writeProject(project: string): void {
  mkdirSync(join(project, 'briefs'), { recursive: true });
  for (const id of ['T-001', 'T-002', 'T-003']) {
    writeFileSync(join(project, 'briefs', `${id}.md`), BRIEF.replaceAll('T-002', id));
  }
  writeFileSync(join(project, 'briefs', 'T-002.checks.json'), JSON.stringify({ schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'unit', argv: ['node', '--test'], timeoutMs: 60000 }] }));
  startRun(project, RUN, { events: readStep('src/a.ts'), workerName: 'qwen' });
  finishRun(project, RUN, 'completed');
  const directory = join(project, '.tinysdd', 'launches', LAUNCH);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id: LAUNCH, taskId: 'T-002', worker: 'qwen', workerSource: 'default', requestedAt: new Date(Date.now() - 600_000).toISOString(), status: 'running', pid: process.pid }));
  writeFileSync(join(directory, 'result.json'), JSON.stringify({ ok: true, data: { schemaVersion: 1, runId: RUN, taskId: 'T-002', outcome: 'completed', changedPaths: [], scopeViolations: [] } }));
}

describe('reading the page in a browser', () => {
  let harness: Harness;
  let browser: Browser;
  const contexts: BrowserContext[] = [];

  before(async () => {
    const folder = makeTempDir();
    writeFileSync(join(folder, 'next.json'), envelope());
    harness = await startHarness({ projects: [{ name: 'alpha' }], next: join(folder, 'next.json'), server: { staticRoot: WEB_ROOT, piAgentDir: join(folder, 'no-pi') } });
    writeProject(harness.projectPath('alpha'));
    touchTasks(harness.projectPath('alpha'), 1);
    await eventually(() => {
      const found = harness.hub.get('alpha');
      return found?.available === true && found.state.snapshot().launches.some((launch) => launch.runId === RUN) && found.state.snapshot().tasks.some((task) => task.title !== null);
    });
    mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch();
  });

  after(async () => {
    for (const context of contexts) {
      await context.close();
    }
    await browser.close();
    await harness.close();
  });

  async function open(options: { size?: { width: number; height: number }; scheme?: 'light' | 'dark'; motion?: 'reduce' | 'no-preference'; script?: () => void } = {}): Promise<{ page: Page; problems: string[] }> {
    const context = await browser.newContext({ viewport: options.size ?? DESKTOP, colorScheme: options.scheme ?? 'light', reducedMotion: options.motion ?? 'reduce' });
    await context.addInitScript((theme) => {
      window.localStorage.setItem('tsui-theme', theme);
    }, options.scheme ?? 'light');
    contexts.push(context);
    if (options.script !== undefined) {
      await context.addInitScript(options.script);
    }
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('response', (response) => {
      // The stub CLI of this test has no `worker events`; the run stream is not what is read here.
      if (response.status() >= 500 && !/\/runs\/[^/]+\/(stream|events)/u.test(response.url())) {
        problems.push(`http ${String(response.status())}: ${response.url()}`);
      }
    });
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Failed to load resource')) {
        problems.push(`console: ${message.text()}`);
      }
    });
    await page.goto(`http://127.0.0.1:${String(harness.port)}/`);
    await page.getByLabel('Access key').fill(harness.key);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.getByRole('heading', { name: 'Projects' }).waitFor();
    return { page, problems };
  }

  const url = (path: string): string => `http://127.0.0.1:${String(harness.port)}${path}`;
  const dialogOf = (page: Page): Locator => page.locator('aside.task-dialog');
  const insideDialog = (page: Page): Promise<boolean> => page.evaluate(() => document.querySelector('aside.task-dialog')?.contains(document.activeElement) === true);
  const focusedKey = (page: Page): Promise<string | null | undefined> => page.evaluate(() => document.activeElement?.getAttribute('data-key'));

  async function openOverview(page: Page): Promise<void> {
    await page.goto(url('/p/alpha/tasks'));
    await page.locator('table.task-table').waitFor();
  }

  async function openInbox(page: Page): Promise<void> {
    await page.goto(url('/p/alpha/inbox'));
    await page.locator('.turn .turn-item').first().waitFor();
  }

  async function openTask(page: Page): Promise<void> {
    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    await dialogOf(page).waitFor();
    await dialogOf(page).locator('.md').waitFor();
  }

  it('opens the task in a dialog, keeps focus inside, and gives it back to the row', async () => {
    const { page, problems } = await open();
    await openOverview(page);
    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    const dialog = dialogOf(page);
    await dialog.waitFor();
    await page.waitForURL('**/p/alpha/t/T-002');
    assert.equal(await dialog.getAttribute('role'), 'dialog');
    assert.equal(await dialog.getAttribute('aria-modal'), 'true');
    const label = await dialog.getAttribute('aria-labelledby');
    assert.match(await page.locator(`#${label ?? 'none'}`).innerText(), /T-002/);
    assert.equal(await page.getByRole('dialog', { name: /T-002/ }).count(), 1);
    assert.ok(await insideDialog(page), 'focus moved into the dialog');
    assert.equal(await page.locator('.main').evaluate((node) => node.hasAttribute('inert')), true, 'the page behind is inert');
    assert.equal(await dialog.evaluate((node) => getComputedStyle(node).animationName), 'none', 'no slide under reduced motion');
    const box = await dialog.boundingBox();
    assert.ok(box !== null && box.width >= 720 && box.width <= 860, `the panel is wide: ${String(box?.width)}`);

    for (let press = 0; press < 70; press += 1) {
      await page.keyboard.press('Tab');
      assert.ok(await insideDialog(page), `Tab ${String(press)} stayed in the dialog`);
    }
    for (let press = 0; press < 40; press += 1) {
      await page.keyboard.press('Shift+Tab');
      assert.ok(await insideDialog(page), `Shift+Tab ${String(press)} stayed in the dialog`);
    }

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForURL('**/p/alpha/tasks');
    assert.equal(await focusedKey(page), 'T-002', 'Escape returns focus to the row');

    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    await dialog.waitFor();
    await page.mouse.click(30, 450);
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await focusedKey(page), 'T-002', 'a click on the backdrop returns focus to the row');

    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    await dialog.getByRole('button', { name: 'Close task panel' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await focusedKey(page), 'T-002', 'the close button returns focus to the row');

    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    await dialog.waitFor();
    await page.goBack();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).pathname, '/p/alpha/tasks', 'Back closes the panel');
    await page.goForward();
    await dialog.waitFor();
    assert.equal(new URL(page.url()).pathname, '/p/alpha/t/T-002');
    assert.deepEqual(problems, []);
  });

  it('opens a task by its address, closes without trapping Back, and slides when motion is allowed', async () => {
    const { page, problems } = await open({ motion: 'no-preference' });
    await openOverview(page);
    await page.goto(url('/p/alpha/t/T-002'));
    const dialog = dialogOf(page);
    await dialog.waitFor();
    await page.locator('table.task-table tbody tr').first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('table.task-table tbody tr').count(), 3, 'the overview is behind the panel');
    assert.equal(await dialog.evaluate((node) => getComputedStyle(node).animationName), 'task-slide');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).pathname, '/p/alpha/tasks');
    assert.equal(await focusedKey(page), 'T-002');
    await page.goBack();
    assert.notEqual(new URL(page.url()).pathname, '/p/alpha/t/T-002', 'Back left the page it came from, not the closed panel');
    assert.deepEqual(problems, []);
  });

  it('fills a phone screen', async () => {
    const { page, problems } = await open({ size: PHONE });
    await openOverview(page);
    await openTask(page);
    const box = await dialogOf(page).boundingBox();
    assert.equal(box?.width, PHONE.width);
    assert.equal(box.height, PHONE.height);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, 'no sideways scroll');
    assert.ok((await page.evaluate(() => (document.querySelector('.md-scroll') ?? document.body).scrollWidth)) > 0);
    await dialogOf(page).screenshot({ path: join(SHOTS, 'panel-light-phone.png') });
    assert.deepEqual(problems, []);
  });

  it('renders the brief as Markdown, shows hostile text as text, and toggles the source', async () => {
    const { page, problems } = await open();
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await openOverview(page);
    await openTask(page);
    const md = dialogOf(page).locator('.md');
    await md.getByRole('heading', { level: 3, name: 'Task T-002: validate reservations' }).waitFor();
    await md.getByRole('heading', { level: 4, name: 'Requirements' }).waitFor();
    assert.equal(await md.locator('ol > li').count(), 3);
    assert.equal(await md.locator('ol ul > li').count(), 2, 'a nested list');
    assert.equal(await md.locator('blockquote').count(), 1);
    const table = md.locator('.md-scroll table');
    assert.equal(await table.locator('thead th').count(), 3);
    assert.equal(await md.locator('.md-scroll').first().getAttribute('tabindex'), '0', 'the table box scrolls by keyboard');
    assert.equal(await md.locator('.md-scroll').first().evaluate((node) => getComputedStyle(node).overflowX), 'auto');
    assert.match(await md.locator('pre.md-pre').innerText(), /export function reserve/);
    const external = md.locator('a', { hasText: 'the issue' });
    assert.equal(await external.getAttribute('href'), 'https://example.test/issues/1');
    assert.equal(await external.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await external.getAttribute('target'), '_blank');
    assert.equal(await md.locator('a', { hasText: 'the spec' }).getAttribute('href'), 'docs/spec.md');
    assert.equal(await md.locator('a[href^="javascript"]').count(), 0);
    await md.getByText('not a link', { exact: false }).waitFor();
    assert.match(await md.innerText(), /<script>window\.pwned = 1<\/script>/, 'raw HTML is shown as text');
    assert.equal(await dialogOf(page).locator('script').count(), 0);
    assert.equal(await page.evaluate(() => 'pwned' in window), false);
    assert.equal(await dialogOf(page).locator('img').count(), 0, 'an image is not loaded');
    assert.match(await md.locator('.md-image').innerText(), /flow diagram.*img\/flow\.png/s);
    assert.equal(requests.filter((request) => request.includes('flow.png')).length, 0, 'and not requested');
    const widest = await md.evaluate((node) => Math.max(...[...node.querySelectorAll('p')].map((paragraph) => paragraph.getBoundingClientRect().width)));
    assert.ok(widest < 760, `prose keeps a reading width (${String(widest)}px)`);

    await dialogOf(page).locator('.file-bar').getByRole('button', { name: 'Source' }).click();
    assert.match(await dialogOf(page).locator('pre.prose').innerText(), /^# Task T-002: validate reservations/);
    assert.equal(await dialogOf(page).getByRole('button', { name: 'Source' }).getAttribute('aria-pressed'), 'true');
    await dialogOf(page).getByRole('button', { name: 'Source' }).click();
    await dialogOf(page).locator('.md').waitFor();
    assert.deepEqual(problems, []);
  });

  it('photographs the panel with a rendered brief in both themes', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      const { page } = await open({ scheme });
      await openOverview(page);
      await openTask(page);
      await dialogOf(page).screenshot({ path: join(SHOTS, `panel-${scheme}-desktop.png`) });
      await dialogOf(page).locator('.detail-body').evaluate((node) => {
        node.scrollTo({ top: 520 });
      });
      await dialogOf(page).screenshot({ path: join(SHOTS, `panel-brief-${scheme}-desktop.png`) });
    }
  });

  it('explains terms with a ? that works by keyboard, and shows one hint on the first visit', async () => {
    const { page, problems } = await open();
    await page.goto(url('/p/alpha/inbox'));
    const hint = page.locator('.first-hint');
    await hint.waitFor();
    assert.match(await hint.innerText(), /two of them are yours/);
    await hint.getByRole('button', { name: 'Got it' }).click();
    await hint.waitFor({ state: 'hidden' });
    await page.reload();
    await page.locator('.view-inbox .turn').waitFor();
    assert.equal(await page.locator('.first-hint').isVisible(), false, 'the dismissal is remembered');

    const turnHelp = page.locator('.view-head').getByRole('button', { name: 'Explain: Your turn' });
    await turnHelp.focus();
    assert.equal(await turnHelp.getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Enter');
    assert.equal(await turnHelp.getAttribute('aria-expanded'), 'true');
    const body = page.locator(`#${(await turnHelp.getAttribute('aria-controls')) ?? 'none'}`);
    await body.getByText('TinySDD does none of them on its own.').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await turnHelp.getAttribute('aria-expanded'), 'false');
    assert.equal(await focusedKey(page), 'help:your-turn', 'focus stays on the ? after Escape');

    await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Work log/ }).click();
    await page.getByRole('button', { name: 'Explain: Status' }).click();
    const statuses = page.locator('.help-body:visible');
    for (const word of ['waits for you', 'running', 'ready', 'blocked', 'accepted', 'stale', 'closed', 'superseded']) {
      await statuses.getByText(word, { exact: true }).waitFor();
    }
    await page.mouse.click(5, 5);
    await statuses.waitFor({ state: 'hidden' });
    assert.deepEqual(problems, []);
  });

  it('closes a help text with Escape before it closes the dialog, and explains the sections', async () => {
    const { page } = await open();
    await openOverview(page);
    await openTask(page);
    const dialog = dialogOf(page);
    for (const name of ['Explain: Brief', 'Explain: Allowed paths', 'Explain: Protected paths', 'Explain: Checks', 'Explain: Approve', 'Explain: Run', 'Explain: Review', 'Explain: Worker', 'Explain: Dependencies']) {
      assert.ok((await dialog.getByRole('button', { name, exact: true }).count()) >= 1, name);
    }
    await dialog.getByRole('button', { name: 'Explain: Review', exact: true }).first().click();
    await dialog.getByText('accepted', { exact: false }).first().waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), true, 'the first Escape closed the help only');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  });

  it('copies on a page without the clipboard API, and says so when it cannot', async () => {
    const script = (): void => {
      Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true });
      document.addEventListener('copy', (event) => {
        const target = event.target;
        const value = target instanceof HTMLTextAreaElement ? target.value : '';
        Reflect.set(window, 'copied', value);
      });
    };
    const { page, problems } = await open({ script });
    await openInbox(page);
    assert.equal(await page.evaluate(() => Reflect.get(navigator, 'clipboard')), undefined, 'the clipboard API is gone');
    await page.locator('#card-T-003 details.tech summary').click();
    const command = page.locator('#card-T-003 .command:visible');
    await command.getByRole('button', { name: /Copy command/ }).click();
    await command.locator('button', { hasText: 'Copied' }).waitFor();
    assert.equal(await command.getByRole('status').innerText(), 'Copied', 'and it is announced');
    assert.match(await page.evaluate(() => String(Reflect.get(window, 'copied'))), /^tinysdd --project .* task approve/);
    assert.equal(await page.locator('textarea.offscreen').count(), 0, 'the temporary textarea is removed');

    const refused = await open({ script: () => {
      Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true });
      Reflect.set(document, 'execCommand', () => false);
    } });
    await openInbox(refused.page);
    await refused.page.locator('#card-T-003 details.tech summary').click();
    const other = refused.page.locator('#card-T-003 .command:visible');
    await other.getByRole('button', { name: /Copy command/ }).click();
    await other.locator('button', { hasText: 'Press ⌘C / Ctrl+C' }).waitFor();
    assert.equal(await other.locator('button', { hasText: 'Copied' }).count(), 0, 'it never says Copied without a copy');
    assert.match(await refused.page.evaluate(() => String(window.getSelection())), /tinysdd --project/, 'the text is selected for Ctrl+C');
    assert.deepEqual(problems, []);
  });

  it('shows where you are on every view below the overview, and Back works through them', async () => {
    const { page, problems } = await open();
    await openOverview(page);
    await openTask(page);
    await dialogOf(page).getByRole('navigation', { name: 'Breadcrumb' }).getByText('T-002').waitFor();
    await dialogOf(page).getByRole('link', { name: RUN }).first().click();
    await page.waitForURL(`**/p/alpha/r/${RUN}`);
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await crumbs.getByRole('link', { name: 'T-002' }).waitFor();
    assert.deepEqual(await crumbs.locator('li').allInnerTexts(), ['alpha', 'T-002', RUN]);
    assert.equal(await crumbs.locator('[aria-current="page"]').innerText(), RUN);
    await page.screenshot({ path: join(SHOTS, 'run-breadcrumb-light-desktop.png') });

    await crumbs.getByRole('link', { name: 'T-002' }).click();
    await page.waitForURL('**/p/alpha/t/T-002');
    await dialogOf(page).waitFor();
    await page.goBack();
    await page.waitForURL(`**/p/alpha/r/${RUN}`);
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'alpha' }).click();
    await page.waitForURL('**/p/alpha');
    assert.equal(await dialogOf(page).isVisible(), false);
    await page.goBack();
    await page.waitForURL(`**/p/alpha/r/${RUN}`);
    await page.goBack();
    await page.waitForURL('**/p/alpha/t/T-002');
    await dialogOf(page).waitFor();
    await page.goBack();
    await page.waitForURL('**/p/alpha/tasks');
    await dialogOf(page).waitFor({ state: 'hidden' });

    await page.goto(url(`/p/alpha/r/${RUN}`));
    await page.getByRole('link', { name: 'tiny-sdd', exact: true }).click();
    await page.getByRole('heading', { name: 'Projects' }).waitFor();
    await page.goto(url('/add'));
    assert.deepEqual(await page.getByRole('navigation', { name: 'Breadcrumb' }).locator('li').allInnerTexts(), ['Add project']);
    // The project opens on the Features board; this harness has no feature service, so its list answers 500.
    assert.deepEqual(problems.filter((line) => !line.includes('/features')), []);
  });

  it('wraps the breadcrumb on a phone', async () => {
    const { page } = await open({ size: PHONE, scheme: 'dark' });
    await page.goto(url(`/p/alpha/r/${RUN}`));
    await page.getByRole('navigation', { name: 'Breadcrumb' }).waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, 'no sideways scroll');
    await page.screenshot({ path: join(SHOTS, 'run-breadcrumb-dark-phone.png') });
  });

  it('asks for provider and model by hand when Pi’s list cannot be read, and says where the names come from', async () => {
    const { page, problems } = await open();
    harness.stub.set({ passthrough: { init: REAL_CLI } });
    const folder = makeProjectDir(harness.root, 'plain', { initialised: false });
    await page.goto(url('/add'));
    await page.getByLabel('Folder on the daemon’s machine').fill(folder);
    await page.getByLabel('Folder on the daemon’s machine').press('Enter');
    await page.getByText(/has no \.tinysdd\/config\.json/).waitFor();
    await page.getByText(/The list of Pi models could not be read/).waitFor();
    assert.match(await page.locator('.setup').innerText(), /models\.json in Pi’s agent directory/);
    await page.getByLabel('Provider').fill('titan');
    await page.getByLabel('Model', { exact: true }).fill('titan/llamacpp/other-model');
    await page.getByText('No model profile names this model.').waitFor();
    assert.match(await page.locator('.setup .command').innerText(), /tinysdd profiles new --route titan\/llamacpp\/other-model/);
    await page.getByRole('button', { name: 'Initialise project' }).click();
    await page.getByText(/is a git project initialised for TinySDD/).waitFor();
    assert.deepEqual(problems.filter((problem) => !problem.includes('404')), []);
  });
});
