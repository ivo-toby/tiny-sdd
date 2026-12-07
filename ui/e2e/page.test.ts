// One end-to-end test of the page in a real Chromium: a daemon on an ephemeral port, a temp project built
// from the recorded fixtures plus a few tasks of its own, and the stub `tinysdd` binary.
// Run it with `npm run test:browser`. It is not part of `gate` because CI has no browser yet.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { isRecord } from '../dist/result.js';
import { writeRun } from '../dist/review/engine-fixtures.js';
import { makeTempDir } from '../dist/testing.js';
import { appendEvents, checkStep, finishRun, readStep, startRun, thinkingStep, type RawEvent } from '../dist/tinysdd/run-fixtures.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';
import { createSettingsRig } from './settings-rig.ts';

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

const BRIEF = (id: string): string => `# Task ${id}: validate reservations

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

function writeBriefs(project: string): void {
  mkdirSync(join(project, 'briefs'), { recursive: true });
  for (const id of ['T-001', 'T-002', 'T-003', 'T-004']) {
    writeFileSync(join(project, 'briefs', `${id}.md`), BRIEF(id));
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

const RUN_ID = `worker-${new Date().toISOString().replace(/[:.]/gu, '-')}-abcd1234`;

const PI_FILLER = 150;
const PI_MODELS = {
  providers: {
    titan: { baseUrl: 'http://fake-host.invalid/v1', apiKey: 'sk-fake-not-a-real-key', models: [{ id: 'titan/llamacpp/flint-ud-q3-256k' }, { id: 'titan/llamacpp/gemma4-26b-a4b-2x64k' }, { id: 'titan/llamacpp/other-model' }, ...Array.from({ length: PI_FILLER }, (_, index) => ({ id: `titan/llamacpp/filler-${String(index)}` }))] },
    local: { models: [{ id: 'qwen-local' }] },
  },
};

const T0 = Date.now() - 60_000;

const EDIT = (path: string, at: number): RawEvent[] => [
  { type: 'tool_execution_start', toolName: 'edit', args: { path }, timestamp: T0 + at },
  { type: 'tool_execution_end', toolName: 'edit', isError: false, result: { content: [{ type: 'text', text: `edited ${path}` }] }, timestamp: T0 + 100 + at },
];

/** What the worker writes first, after it, and last; the run view is checked while the file grows. */
const STAGE_ONE: RawEvent[] = [...readStep('src/a.ts'), ...readStep('tests/a.test.mjs', 2000)];
const STAGE_TWO: RawEvent[] = [
  ...thinkingStep('The test expects three items.\nThe loop drops the last one.\nOff by one in the slice.', 'I will change the slice bound.\nThen I run the unit check.', 4000),
  ...EDIT('src/a.ts', 5000),
  { type: 'tool_execution_start', toolName: 'edit', args: { path: 'src/protected.ts' }, timestamp: T0 + 6000 },
  { type: 'tool_execution_end', toolName: 'edit', isError: true, result: { content: [{ type: 'text', text: 'path is not allowed: src/protected.ts' }] }, timestamp: T0 + 6100 },
  ...checkStep(false, 7000),
  { type: 'queue_update', timestamp: T0 + 7900 },
];
const BULK: RawEvent[] = Array.from({ length: 14 }, (_, index) => readStep(`src/file-${String(index)}.ts`, 8000 + index * 400)).flat();
const STAGE_THREE: RawEvent[] = [...EDIT('src/a.ts', 14_000), ...checkStep(true, 15_000), ...thinkingStep('', 'The unit check passes. The slice is fixed.', 16_000)];

async function openPage(browser: Browser, harness: Harness, options: { width: number; height: number; scheme: 'light' | 'dark' }): Promise<{ context: BrowserContext; page: Page; problems: string[] }> {
  const context = await browser.newContext({ viewport: { width: options.width, height: options.height }, colorScheme: options.scheme, reducedMotion: 'reduce' });
  await context.addInitScript((theme) => {
    window.localStorage.setItem('tsui-theme', theme);
  }, options.scheme);
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      problems.push(`console: ${message.text()} ${message.location().url}`);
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
    const piDirectory = join(fixtureDirectory, 'pi');
    mkdirSync(piDirectory);
    writeFileSync(join(piDirectory, 'models.json'), JSON.stringify(PI_MODELS));
    harness = await startHarness({ projects: [{ name: 'alpha' }, { name: 'bare', initialised: false }], next: join(fixtureDirectory, 'before.json'), server: { staticRoot: WEB_ROOT, piAgentDir: piDirectory, runPoll: { pollMs: 100, maxPollMs: 300 } }, settings: createSettingsRig().settings });
    harness.stub.set({ passthrough: { 'worker events': REAL_CLI, init: REAL_CLI } });
    const project = harness.projectPath('alpha');
    writeBriefs(project);
    touchTasks(project, 2);
    launchDirectory = startLaunch(project);
    startRun(project, RUN_ID, { events: STAGE_ONE, workerName: 'qwen' });
    await eventually(() => {
      const found = harness.hub.get('alpha');
      return found?.available === true && found.state.snapshot().tasks.some((task) => task.title !== null) && found.state.snapshot().launches.some((launch) => launch.state === 'running' && launch.runId === RUN_ID);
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
    await runShots();
  });

  it('moves between the views of a project by path, shows counts, and starts dark whatever the system prefers', async () => {
    const context = await browser.newContext({ viewport: DESKTOP, colorScheme: 'light', reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${String(harness.port)}/`);
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark', 'no stored choice: dark, though the system is light');
    await logIn(page, harness.key);
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/inbox`);
    await page.getByRole('heading', { level: 1, name: 'Inbox' }).waitFor();
    const nav = page.getByRole('navigation', { name: 'Project views' });
    for (const [name, path, heading] of [['Tasks', '/p/alpha/tasks', 'Tasks'], ['Runs', '/p/alpha/runs', 'Runs'], ['Conversations', '/p/alpha/conversations', 'Conversations'], ['Changes', '/p/alpha/changes', 'Changes'], ['Usage', '/p/alpha/usage', 'Usage'], ['Settings', '/p/alpha/settings', 'Settings'], ['Inbox', '/p/alpha', 'Inbox']] as const) {
      await nav.getByRole('link', { name: new RegExp(`^${name}`, 'u') }).click();
      await page.waitForURL(`**${path}`);
      await page.getByRole('heading', { level: 1, name: heading }).waitFor();
      assert.equal(await nav.getByRole('link', { name: new RegExp(`^${name}`, 'u') }).getAttribute('aria-current'), 'page', name);
      assert.equal(await page.locator('.view:not([hidden])').count(), 1, `${name} is the only view shown`);
    }
    await nav.getByRole('link', { name: /^Runs/ }).click();
    const runs = page.locator('table.runs-index');
    await runs.locator('a.run-link').first().waitFor();
    assert.match(await runs.innerText(), /T-002[\s\S]*qwen/);
    await nav.getByRole('link', { name: /^Conversations/ }).click();
    await page.getByRole('button', { name: 'New conversation' }).waitFor();
    await nav.getByRole('link', { name: /^Settings/ }).click();
    await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
    await page.getByRole('button', { name: 'all projects' }).waitFor();
    await page.goBack();
    await page.waitForURL('**/p/alpha/conversations');
    await page.locator('.topbar').getByRole('button', { name: 'Light theme' }).click();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
    await page.reload();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light', 'a stored choice wins');
    await context.close();
  });

  it('starts a project from an empty directory, registers it, and repairs an unavailable one', async () => {
    const { context, page, problems } = await openPage(browser, harness, { ...DESKTOP, scheme: 'light' });
    await logIn(page, harness.key);
    const folder = join(harness.root, 'fresh', 'app');
    await addFromNothing(page, folder);
    // The recorded state of a new project names a run that has no folder: the change of that run is not found, and the browser logs it.
    assert.deepEqual(problems.filter((problem) => !problem.includes('/diff?scope=task')), [], 'no console error, page error or CSP violation while adding');
    await repairBare(page);
    assert.deepEqual(problems.filter((problem) => !problem.includes('/diff?scope=task')), [], 'no console error, page error or CSP violation while repairing');
    await context.close();
    const phone = await openPage(browser, harness, { ...PHONE, scheme: 'dark' });
    await logIn(phone.page, harness.key);
    await phone.page.getByRole('link', { name: 'Add project' }).click();
    await phone.page.getByLabel('Folder on the daemon’s machine').fill(join(harness.root, 'phone', 'app'));
    await phone.page.getByRole('button', { name: 'Check folder' }).click();
    await phone.page.getByRole('button', { name: 'Create folder and git repository' }).waitFor();
    assert.ok((await sidewaysScroll(phone.page)) <= 0, 'the add flow does not scroll sideways on a phone');
    await shoot(phone.page, 'add', 'dark', 'phone');
    await phone.context.close();
  });

  async function addFromNothing(page: Page, folder: string): Promise<void> {
    await page.getByRole('link', { name: 'Add project' }).click();
    await page.waitForURL('**/add');
    await page.getByRole('heading', { name: 'Add project' }).waitFor();
    // A path outside the roots is a finding, not a change.
    await page.getByLabel('Folder on the daemon’s machine').fill('/etc/not-here');
    await page.getByRole('button', { name: 'Check folder' }).click();
    await page.getByText(/is not inside a project root/).waitFor();
    await page.getByRole('button', { name: 'Change path' }).click();

    await page.getByLabel('Folder on the daemon’s machine').fill(folder);
    await shoot(page, 'add-path', 'light', 'desktop');
    await page.getByLabel('Folder on the daemon’s machine').press('Enter');
    await page.getByText(/does not exist/).waitFor();
    assert.equal(existsSync(folder), false, 'checking a path creates nothing');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Create folder and git repository', 'focus moves to the next action');
    await page.keyboard.press('Enter');
    await page.getByText(/has no \.tinysdd\/config\.json/).waitFor();
    assert.ok(existsSync(join(folder, '.git')), 'the folder and its git repository exist now');
    assert.equal(existsSync(join(folder, '.tinysdd')), false, 'nothing is initialised yet');

    await chooseModel(page);
    await page.getByLabel('Worker name').fill('coder');
    await shoot(page, 'add-init', 'light', 'desktop');
    await page.getByRole('button', { name: 'Initialise project' }).click();
    await page.getByText('Choose a profile.').waitFor();
    await page.getByLabel('Model profile (several match this model)').selectOption('titan-gemma4-26b-a4b-2x64k-v1');
    await page.getByRole('button', { name: 'Initialise project' }).click();
    await page.getByText(/is a git project initialised for TinySDD/).waitFor();
    const config: unknown = JSON.parse(readFileSync(join(folder, '.tinysdd', 'config.json'), 'utf8'));
    assert.ok(isRecord(config));
    assert.equal(config['defaultWorker'], 'coder');
    assert.deepEqual(config['workers'], { coder: { type: 'pi', provider: 'titan', model: 'titan/llamacpp/gemma4-26b-a4b-2x64k', profile: 'titan-gemma4-26b-a4b-2x64k-v1' } });

    assert.equal(await page.getByLabel('Project name').inputValue(), 'app');
    await shoot(page, 'add-register', 'light', 'desktop');
    await page.getByRole('button', { name: 'Register project' }).click();
    await page.waitForURL('**/p/app');
    await page.getByRole('heading', { level: 1, name: 'Inbox' }).waitFor();
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'app' }).waitFor();
  }

  /** Provider, then a model of that provider from a filterable list, then the profiles whose route is that model. */
  async function chooseModel(page: Page): Promise<void> {
    const provider = page.getByLabel('Provider');
    await provider.waitFor();
    assert.deepEqual(await provider.locator('option').allTextContents(), ['Choose a provider…', `titan (${String(PI_FILLER + 3)})`, 'local (1)']);
    await page.getByText('Choose a provider first.').waitFor();
    await provider.selectOption('titan');
    const models = page.getByLabel('Model', { exact: true });
    assert.equal(await models.locator('option').count(), PI_FILLER + 3);
    await page.getByLabel('Filter models').fill('OTHER');
    await page.getByText('1 of 153 models').waitFor();
    await models.selectOption('titan/llamacpp/other-model');
    await page.getByText('No model profile names this model.').waitFor();
    assert.match(await page.locator('.setup .command').innerText(), /tinysdd profiles new --route titan\/llamacpp\/other-model/);
    await page.getByLabel('Filter models').fill('flint');
    await models.selectOption('titan/llamacpp/flint-ud-q3-256k');
    await page.getByText('titan-flint-ud-q3-256k-v1 (baseline, pass@1 70%)').waitFor();
    await page.getByLabel('Filter models').fill('gemma');
    assert.equal(await models.locator('option').count(), 1);
    await models.selectOption('titan/llamacpp/gemma4-26b-a4b-2x64k');
    const profile = page.getByLabel('Model profile (several match this model)');
    assert.deepEqual(await profile.locator('option').allInnerTexts(), ['Choose…', 'titan-gemma4-26b-a4b-2x64k-lim-v1 (baseline, pass@1 78%)', 'titan-gemma4-26b-a4b-2x64k-v1 (baseline, pass@1 76%)']);
  }

  async function repairBare(page: Page): Promise<void> {
    await page.goto(`http://127.0.0.1:${String(harness.port)}/`);
    const row = page.locator('tr', { hasText: 'bare' });
    await row.getByText('unavailable').waitFor();
    await row.getByRole('link', { name: 'Repair bare' }).click();
    await page.waitForURL('**/p/bare/repair');
    await page.getByRole('heading', { name: 'Repair bare' }).waitFor();
    await page.getByText(/has no \.tinysdd\/config\.json/).waitFor();
    await page.getByText(/already registered \(id bare\)/).waitFor();
    await page.getByLabel('Set up a worker now').uncheck();
    await page.getByRole('button', { name: 'Initialise project' }).click();
    await page.getByText(/is already registered as "bare"/).waitFor();
    await shoot(page, 'repair', 'light', 'desktop');
    await page.getByRole('link', { name: 'Open project' }).click();
    await page.waitForURL('**/p/bare');
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'bare' }).waitFor();
    assert.equal(harness.hub.get('bare')?.available, true);
  }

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
    await turn.locator('#card-T-003').getByRole('heading', { name: /^Part 3 of 4: / }).waitFor();
    await inboxChecks(page);
    // The one-click button leads the row; the smaller choices follow it, and nothing here needs a form before the click.
    const approve = turn.locator('#card-T-003');
    const buttons = await approve.locator('.card-buttons button, .card-buttons a').allInnerTexts();
    assert.deepEqual(buttons, ['Go: build this part', 'Read the full brief', 'Approve without starting', 'Not yet']);
    assert.equal(await approve.locator('form').count(), 0, 'no form is open before the click');
    await shoot(page, 'inbox', 'light', 'desktop');
    await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Tasks/ }).click();
    await page.waitForURL('**/p/alpha/tasks');
    const rows = page.locator('table.task-table tbody tr');
    assert.equal(await rows.count(), 4);
    const running = page.locator('table.task-table tr', { hasText: 'T-002' });
    await running.locator('.pill-running').waitFor();
    const firstTick = await running.locator('.elapsed').innerText();
    await page.waitForFunction((before) => document.querySelector('tr .elapsed')?.textContent !== before, firstTick);
    await shoot(page, 'tasks', 'light', 'desktop');
    assert.match(await running.innerText(), /Task T-002: validate reservations/, 'the table shows the title of the brief');
    assert.match(await running.innerText(), /qwen\s+qwen3-coder-30b/, 'and the model next to the worker');
    assert.doesNotMatch(await running.innerText(), /briefs\/T-002\.md/, 'the brief path moved to the task view');
    await reloadDotted(page);
    problems.splice(0); // the unknown task T-1.2 makes the browser log its own 404s

    await followRun(page, problems);

    // Keyboard: the table has one tab stop; the arrow keys move between rows.
    const links = page.locator('table.task-table a.task-link');
    await links.first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-key')), 'T-002');

    // A task changes status in the project; the page follows without a reload.
    await page.evaluate(() => Reflect.set(globalThis, 'noReload', 1));
    writeRun(harness.projectPath('alpha'), 'worker-2026-12-01T10-00-05-000Z-abcd1234', 'T-002'); // the finished run keeps its packet, result and patch, which the card reads the size of the change from
    harness.stub.set({ replay: { next: join(fixtureDirectory, 'after.json') } });
    writeFileSync(join(launchDirectory, 'result.json'), JSON.stringify({ ok: true, data: { schemaVersion: 1, runId: 'worker-2026-12-01T10-00-05-000Z-abcd1234', taskId: 'T-002', outcome: 'completed', changedPaths: [], scopeViolations: [] } }));
    touchTasks(harness.projectPath('alpha'), 1);
    await running.getByText('waits for you').waitFor({ timeout: 15_000 });
    assert.equal(await running.locator('.pill-running').count(), 0, 'T-002 no longer shows as running');
    assert.equal(await page.evaluate(() => {
      const marker: unknown = Reflect.get(globalThis, 'noReload');
      return marker;
    }), 1, 'the page did not reload');
    await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Inbox/ }).click();
    await turn.locator('#card-T-002').getByRole('heading', { name: 'Part 2 of 4 is built' }).waitFor();
    await showCli(turn.locator('#card-T-002'));
    assert.match(await turn.innerText(), /task review --id T-002 --verdict <accepted\|revision\|blocked> --evidence <path> --by <you>/);
    await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Tasks/ }).click();

    await page.locator('a.task-link', { hasText: 'T-002' }).click();
    await page.waitForURL('**/p/alpha/t/T-002');
    const detail = page.locator('aside.task-dialog');
    await detail.getByText('The worker must keep the public API').waitFor();
    await detail.locator('.path-list').getByText('src/core.ts').waitFor();
    await detail.getByText('typecheck', { exact: true }).waitFor();
    await detail.getByText('brief matches the spec').waitFor();
    await detail.getByText('worker-2026-12-01T10-00-05-000Z-abcd1234').first().waitFor();
    await shoot(page, 'task', 'light', 'desktop');

    assert.deepEqual(problems, [], 'no console error, page error or CSP violation');
    await context.close();
  }

  /** Opens the command behind a card: it sits in the technical details, folded until the summary is pressed. */
  async function showCli(card: Locator): Promise<void> {
    const details = card.locator('details.tech');
    assert.equal(await card.locator('.command').isVisible(), false, 'the command starts folded away');
    await details.locator('summary').click();
    assert.equal(await details.evaluate((node) => node instanceof HTMLDetailsElement && node.open), true);
    await card.locator('.command').waitFor();
  }

  /** What the inbox shows: the board with a chip per task, cards with their commands in the details, the running row. */
  async function inboxChecks(page: Page): Promise<void> {
    const card = page.locator('#card-T-003');
    await showCli(card);
    assert.match(await card.innerText(), /tinysdd --project .* task approve --id T-003 --by <you> --reason "<why>"/);
    await card.locator('details.tech summary').click();
    assert.equal(await card.locator('.command').isVisible(), false, 'folding the details hides it again');
    const columns = page.locator('.board .board-col');
    assert.deepEqual((await columns.locator('.board-cap').allInnerTexts()).map((text) => text.toLowerCase()), ['waits for your go', 'worker builds', 'reviewer checks', 'waits for your ok', 'done', 'later']);
    const chips = async (column: string): Promise<string[]> => page.locator(`.board-${column} .chip`).allInnerTexts();
    assert.deepEqual([await chips('go'), await chips('build'), await chips('review'), await chips('ok'), await chips('done'), await chips('later')], [['T-003'], ['T-002'], [], [], ['T-001'], ['T-004']]);
    assert.equal(await page.locator('.board-review .board-empty').innerText(), 'nothing right now');
    assert.equal(await page.locator('.board-later .board-note').innerText(), 'needs T-003 first', 'a part that waits says what for');
    assert.equal(await page.locator('.board-go .chip').getAttribute('href'), '#card-T-003', 'a chip leads to its card');
    const live = page.locator('.run-rows a.run-row');
    await live.waitFor();
    assert.match(await live.innerText(), /T-002\s+qwen · qwen3-coder-30b[\s\S]*follow →/);
    assert.equal(await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Inbox/ }).getAttribute('aria-current'), 'page');
    assert.match(await page.getByRole('navigation', { name: 'Project views' }).innerText(), /Inbox\s*1[\s\S]*Tasks\s*1\/4[\s\S]*Runs\s*1 live/);
    assert.match(await page.locator('.statusline').innerText(), /alpha[\s\S]*feature feat-one/);
  }

  /** A task id with a dot is an id, not a file: a reload of its address still gets the page. */
  async function reloadDotted(page: Page): Promise<void> {
    for (const path of ['/p/alpha/t/T-1.2', `/p/alpha/r/${RUN_ID}`]) {
      const response = await page.goto(`http://127.0.0.1:${String(harness.port)}${path}`);
      assert.equal(response?.status(), 200, path);
      await page.locator('.topbar').waitFor();
    }
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/tasks`);
    await page.locator('table.task-table').waitFor();
  }

  /** The commands wrap at spaces only; a word wider than the block scrolls inside the block. */
  async function checkCommandWrap(page: Page): Promise<void> {
    const broken = await page.evaluate(() => {
      const lineHeight = (element: Element): number => Number.parseFloat(getComputedStyle(element).lineHeight);
      return [...document.querySelectorAll('.command .word')].filter((word) => word.getBoundingClientRect().height > lineHeight(word) * 1.5).length;
    });
    assert.equal(broken, 0, 'no word of a command is broken across lines');
    const scrolls = await page.evaluate(() => [...document.querySelectorAll('.command pre')].some((pre) => pre.scrollWidth > pre.clientWidth));
    assert.ok(scrolls, 'a word wider than the block makes the block scroll');
    assert.ok((await sidewaysScroll(page)) <= 0, 'the page does not scroll sideways');
  }

  /** Opens the run of the running task from the table and watches its output grow, then finish. */
  async function followRun(page: Page, problems: string[]): Promise<void> {
    const project = harness.projectPath('alpha');
    await page.locator('table.task-table tr', { hasText: 'T-002' }).getByRole('link', { name: /follow/ }).click();
    await page.waitForURL(`**/p/alpha/r/${RUN_ID}`);
    assert.equal(await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Runs/ }).getAttribute('aria-current'), 'page', 'a run belongs to the Runs entry of the navigation');
    const run = page.locator('section.run');
    await run.getByRole('heading', { level: 1 }).getByText(RUN_ID).waitFor();
    await run.locator('.run-who').getByText('qwen', { exact: true }).waitFor();
    await run.locator('.run-who').getByText('qwen3-coder-30b').waitFor();
    await run.locator('.run-status .pill-running').waitFor();
    await run.locator('.fact', { hasText: 'Tool calls' }).getByText('2 / 40').waitFor();
    assert.equal(await run.locator('li.ev').count(), 4);
    assert.match(await run.locator('li.ev').first().innerText(), /tool\s+read\s+src\/a\.ts/i);

    appendEvents(project, RUN_ID, STAGE_TWO);
    await run.locator('li.ev', { hasText: 'I will change the slice bound.' }).waitFor();
    await run.locator('li.ev-check', { hasText: 'unit #1' }).getByText('failed').waitFor();
    await run.locator('.fact', { hasText: 'Check runs' }).getByText('1 / 5').waitFor();
    await run.locator('.fact', { hasText: 'Tokens' }).getByText(/^total 1,500 · in \d[\d,]* · out \d[\d,]*$/u).waitFor();
    assert.match(await run.locator('li.ev-quiet', { hasText: 'queue_update' }).innerText(), /event/i);
    await run.locator('li.ev', { hasText: 'path is not allowed' }).getByText('failed').waitFor();

    // Long text expands in place; the untrusted text stays text.
    const says = run.locator('li.ev-text', { hasText: 'I will change the slice bound.' });
    assert.equal(await says.locator('.ev-full').isVisible(), false);
    await says.getByRole('button', { name: 'Show more' }).click();
    assert.match(await says.locator('.ev-full').innerText(), /Then I run the unit check\./);

    // Filters hide a kind of rows and show it again.
    const checks = run.locator('li.ev-check');
    await run.getByRole('button', { name: 'Checks', exact: true }).click();
    assert.equal(await checks.first().isVisible(), false);
    await run.getByRole('button', { name: 'Checks', exact: true }).click();
    assert.equal(await checks.first().isVisible(), true);

    // Following: at the bottom the page keeps up; after scrolling up it stays put and offers a jump.
    appendEvents(project, RUN_ID, BULK);
    await run.locator('li.ev', { hasText: 'src/file-13.ts' }).first().waitFor();
    await page.waitForFunction(() => document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 48);
    const jump = run.getByRole('button', { name: 'Jump to latest' });
    assert.equal(await jump.isVisible(), false, 'no jump button while following');
    await page.evaluate(() => {
      window.scrollTo({ top: 0 });
    });
    await jump.waitFor();
    appendEvents(project, RUN_ID, STAGE_THREE);
    await run.locator('li.ev', { hasText: 'The unit check passes.' }).waitFor();
    assert.ok((await page.evaluate(() => window.scrollY)) < 200, 'the page does not move once the reader scrolled up');
    await jump.click();
    await page.waitForFunction(() => document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 48);
    assert.equal(await jump.isVisible(), false);

    finishRun(project, RUN_ID, 'completed');
    const outcome = run.locator('li.ev-outcome');
    await outcome.locator('.pill', { hasText: 'completed' }).waitFor();
    await run.locator('.run-status').getByText('completed').waitFor();
    await run.locator('.run-status').getByText(/after 3m 07s/).waitFor();
    assert.equal(await run.locator('.pill-running').count(), 0);
    await shoot(page, 'run', 'light', 'desktop');
    assert.deepEqual(problems, [], 'no console error, page error or CSP violation on the run view');
    await page.goBack();
    await page.waitForURL('**/p/alpha/tasks');
  }

  async function runShots(): Promise<void> {
    for (const [scheme, size, viewport] of [['dark', 'desktop', DESKTOP], ['light', 'phone', PHONE], ['dark', 'phone', PHONE]] as const) {
      const { context, page, problems } = await openPage(browser, harness, { ...viewport, scheme });
      await logIn(page, harness.key);
      await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/r/${RUN_ID}`);
      const outcome = page.locator('li.ev-outcome');
      await outcome.locator('.pill', { hasText: 'completed' }).waitFor();
      await page.locator('li.ev-check').first().waitFor();
      assert.ok((await sidewaysScroll(page)) <= 0, `the run view does not scroll sideways (${scheme} ${size})`);
      await shoot(page, 'run', scheme, size);
      assert.deepEqual(problems, []);
      await context.close();
    }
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
      await page.locator('.turn #card-T-003').waitFor();
      await shoot(page, 'inbox', scheme, 'phone');
      assert.ok((await sidewaysScroll(page)) <= 0, 'the inbox does not scroll sideways');
      for (const summary of await page.locator('details.tech summary').all()) {
        await summary.click();
      }
      await checkCommandWrap(page);
      await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Tasks/ }).click();
      await page.locator('table.task-table').waitFor();
      await shoot(page, 'tasks', scheme, 'phone');
      assert.ok((await sidewaysScroll(page)) <= 0, 'the task list does not scroll sideways');
      for (const view of ['runs', 'conversations', 'changes', 'usage', 'settings']) {
        await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/${view}`);
        await page.locator('.view:not([hidden]) h1.view-title').waitFor();
        await shoot(page, view, scheme, 'phone');
        assert.ok((await sidewaysScroll(page)) <= 0, `${view} does not scroll sideways`);
      }
      await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/tasks`);
      await page.locator('a.task-link', { hasText: 'T-002' }).click();
      await page.waitForURL('**/p/alpha/t/T-002');
      await page.locator('aside.task-dialog').getByText('The worker must keep the public API').waitFor();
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
    await page.locator('aside.task-dialog').getByText('The worker must keep the public API').waitFor();
    await shoot(page, 'task', 'dark', 'desktop');
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha`);
    await page.locator('.turn #card-T-002').waitFor();
    await shoot(page, 'inbox', 'dark', 'desktop');
    for (const view of ['tasks', 'runs', 'conversations', 'changes', 'usage', 'settings']) {
      await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/${view}`);
      await page.locator('.view:not([hidden]) h1.view-title').waitFor();
      await shoot(page, view, 'dark', 'desktop');
    }
    await context.close();
  }
});
