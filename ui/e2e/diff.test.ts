// The diff view in a real Chromium: a run's changes, side by side, collapsed and expanded lines, the task-level
// switch for a revision, a feature, the keyboard, hostile text, and a phone. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { writeDiffRun } from '../dist/diff/fixtures.js';
import { makeTempDir } from '../dist/testing.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1400, height: 900 };
const PHONE = { width: 400, height: 800 };
const FIRST = 'worker-2026-12-01T10-00-05-000Z-aaaa1111';
const SECOND = 'worker-2026-12-01T11-00-05-000Z-bbbb2222';
const THIRD = 'worker-2026-12-01T12-00-05-000Z-cccc3333';
const APPROVAL = { by: 'ivo', reason: 'brief matches the spec', approvedAt: '2026-12-01T09:30:00.000Z', current: true };

const numbered = (count: number, prefix = 'line'): string => Array.from({ length: count }, (_, index) => `${prefix} ${String(index + 1)}`).join('\n') + '\n';
const LONG = `export const message = '${'a very long string that has to wrap inside the diff and never widen the page '.repeat(6)}';`;
const SOURCE = numbered(80, 'const value');
const BASE = { 'src/a.ts': SOURCE, 'README.md': '# readme\n', 'logo.bin': Buffer.from([0, 1, 2, 3]) };
const AFTER_FIRST = {
  ...BASE,
  'src/a.ts': SOURCE.replace('const value 10\n', `const value 10 = 'changed';\n${LONG}\n`).replace('const value 70\n', 'const value seventy\n'),
  'src/new.ts': 'export const created = true;\n',
  'logo.bin': Buffer.from([0, 1, 2, 4]),
};
const AFTER_SECOND = { ...AFTER_FIRST, 'src/a.ts': `${AFTER_FIRST['src/a.ts']}const value 81\n`, 'src/stray.txt': 'outside the allowed files\n', 'big.txt': numbered(5000) };
const HOSTILE = { 'src/<img src=x onerror=window.pwned=1>.ts': '<script>window.pwned = 1</script>\n' };

function envelope(): string {
  const base = { feature: 'feat-one', allow: ['src/a.ts', 'src/new.ts'], protect: [], dependents: [], dependsOn: [], blockedBy: [] };
  const applied = (runId: string): object => ({ runId, appliedAt: '2026-12-01T10:06:00.000Z', files: 2 });
  const tasks = [
    { id: 'T-001', ...base, brief: 'b.md', status: 'ready', order: 1, approval: APPROVAL, applied: applied(SECOND) },
    { id: 'T-002', ...base, brief: 'b.md', status: 'ready', order: 2, approval: APPROVAL, applied: applied(THIRD) },
    { id: 'T-003', ...base, brief: 'b.md', status: 'pending_approval', order: 3 },
  ];
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks, next: null } });
}

describe('the diff view in a browser', () => {
  let harness: Harness;
  let browser: Browser;
  const contexts: BrowserContext[] = [];

  before(async () => {
    const folder = makeTempDir();
    writeFileSync(join(folder, 'next.json'), envelope());
    harness = await startHarness({ projects: [{ name: 'alpha' }], next: join(folder, 'next.json'), server: { staticRoot: WEB_ROOT, piAgentDir: join(folder, 'no-pi') } });
    harness.stub.set({ passthrough: { 'worker events': REAL_CLI } });
    const project = harness.projectPath('alpha');
    mkdirSync(join(project, '.tinysdd', 'runs'), { recursive: true });
    const allowed = ['src/a.ts', 'src/new.ts'];
    writeDiffRun(project, FIRST, { taskId: 'T-001', before: BASE, after: AFTER_FIRST, allowed });
    writeDiffRun(project, SECOND, { taskId: 'T-001', before: AFTER_FIRST, after: AFTER_SECOND, baseRun: FIRST, allowed });
    writeDiffRun(project, THIRD, { taskId: 'T-002', before: {}, after: HOSTILE, allowed });
    for (const run of [FIRST, SECOND, THIRD]) {
      writeFileSync(join(project, '.tinysdd', 'runs', run, 'stdout.jsonl'), '');
    }
    touchTasks(project, 1);
    await eventually(() => {
      const found = harness.hub.get('alpha');
      return found?.available === true && found.state.snapshot().tasks.some((task) => task.applied?.runId === THIRD);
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

  async function open(options: { size?: { width: number; height: number }; scheme?: 'light' | 'dark' } = {}): Promise<{ page: Page; problems: string[] }> {
    const context = await browser.newContext({ viewport: options.size ?? DESKTOP, colorScheme: options.scheme ?? 'light', reducedMotion: 'reduce' });
    await context.addInitScript((theme) => {
      window.localStorage.setItem('tsui-theme', theme);
    }, options.scheme ?? 'light');
    contexts.push(context);
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('response', (response) => {
      if (response.status() >= 500) {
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
  const fileNames = (page: Page): Promise<string[]> => page.locator('.diff-file .diff-path').allInnerTexts();
  const section = (page: Page, path: string): ReturnType<Page['locator']> => page.locator('.diff-file', { has: page.locator('.diff-path', { hasText: new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u') }) });
  const noHorizontalScroll = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  it("reaches a run's changes from the run view, and shows its own delta with the files, counts and marks", async () => {
    const { page, problems } = await open();
    await page.goto(url(`/p/alpha/r/${SECOND}`));
    await page.getByRole('navigation', { name: 'Views of this run' }).getByRole('link', { name: 'Changes' }).click();
    await page.locator('.diff-file').first().waitFor();
    assert.equal(new URL(page.url()).pathname, `/p/alpha/r/${SECOND}/changes`);
    assert.deepEqual((await fileNames(page)).sort(), ['big.txt', 'src/a.ts', 'src/stray.txt']);
    const crumbs = await page.getByRole('navigation', { name: 'Breadcrumb' }).innerText();
    assert.match(crumbs, /alpha[\s\S]*T-001[\s\S]*Changes/u);
    assert.match(await page.locator('.diff-facts').innerText(), /Builds on\s+worker-2026-12-01T10-00-05/u);
    const stray = section(page, 'src/stray.txt');
    assert.match(await stray.innerText(), /outside the allowed files/u);
    assert.match(await section(page, 'big.txt').innerText(), /Too large to show[\s\S]*5000 lines added/u);
    const added = section(page, 'src/a.ts').locator('tr.diff-add').first();
    assert.equal((await added.locator('.diff-mark').innerText()).replace(/\s+/gu, ''), '+added');
    assert.notEqual(await added.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator('.diff-nav-link').count(), 3);
    assert.ok(await noHorizontalScroll(page));
    assert.deepEqual(problems, []);
  });

  it('switches between this run and the whole task for a revision, and keeps the choice in the address', async () => {
    const { page, problems } = await open();
    await page.goto(url(`/p/alpha/r/${SECOND}/changes`));
    await page.locator('.diff-file').first().waitFor();
    await page.getByRole('button', { name: 'Whole task' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.diff-file').length === 5);
    assert.deepEqual((await fileNames(page)).sort(), ['big.txt', 'logo.bin', 'src/a.ts', 'src/new.ts', 'src/stray.txt']);
    assert.match(page.url(), /#scope=task$/u);
    assert.equal(await page.getByRole('button', { name: 'Whole task' }).getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('.run-notice').first().innerText(), /retained workspaces of 2 runs/u);
    assert.match(await section(page, 'logo.bin').innerText(), /Binary file, not shown/u);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.diff-file').length === 5);
    await page.getByRole('button', { name: 'This run' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.diff-file').length === 3);
    assert.deepEqual(problems, []);
  });

  it('opens the task by its applied run with the whole task by default, from the task panel', async () => {
    const { page, problems } = await open();
    await page.goto(url('/p/alpha/t/T-001'));
    await page.getByRole('dialog').waitFor();
    await page.getByRole('dialog').getByRole('link', { name: 'Changes of the whole task' }).click();
    await page.locator('.diff-file').first().waitFor();
    assert.equal(new URL(page.url()).pathname, '/p/alpha/t/T-001/changes');
    assert.equal(await page.locator('.diff-file').count(), 5);
    assert.equal(await page.getByRole('button', { name: 'Whole task' }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('link', { name: /Task T-001/u }).click();
    await page.getByRole('dialog').waitFor();
    assert.deepEqual(problems, []);
  });

  it('collapses unchanged lines and shows them on request, numbered, then the end of the file', async () => {
    const { page, problems } = await open();
    await page.goto(url(`/p/alpha/r/${FIRST}/changes`));
    const file = section(page, 'src/a.ts');
    await file.locator('table').waitFor();
    const gaps = file.locator('tr.diff-gap button');
    assert.deepEqual(await gaps.allInnerTexts(), ['Show 6 unchanged lines', 'Show 53 unchanged lines', 'Show lines below']);
    const before = await file.locator('tr.diff-row').count();
    await gaps.first().click();
    await file.locator('tr.diff-row', { hasText: 'const value 3' }).first().waitFor();
    assert.equal(await file.locator('tr.diff-row').count(), before + 6);
    const first = file.locator('tr.diff-row').first();
    assert.deepEqual(await first.locator('td.diff-no').allInnerTexts(), ['1', '1']);
    assert.match(await first.locator('.diff-text').innerText(), /const value 1/u);
    await file.locator('tr.diff-gap button', { hasText: 'Show lines below' }).click();
    await file.locator('tr.diff-gap', { hasText: 'End of file' }).waitFor();
    assert.equal(await file.locator('tr.diff-gap button', { hasText: 'Show lines below' }).count(), 0);
    assert.ok(await noHorizontalScroll(page));
    assert.deepEqual(problems, []);
  });

  it('wraps long lines inside the diff, and shows side by side on a wide screen only', async () => {
    const { page, problems } = await open();
    await page.goto(url(`/p/alpha/r/${FIRST}/changes`));
    const file = section(page, 'src/a.ts');
    await file.locator('table').waitFor();
    assert.ok(await noHorizontalScroll(page), 'a very long line does not widen the page');
    const long = file.locator('tr.diff-add', { hasText: 'a very long string' }).first();
    const wrapped = (await long.boundingBox())?.height ?? 0;
    assert.ok(wrapped > 40, 'the long line wraps');
    await page.getByRole('button', { name: 'Side by side' }).click();
    await file.locator('table.diff-split').waitFor();
    assert.ok(await file.locator('table.diff-split tr.diff-pair').count() > 3);
    const pair = file.locator('table.diff-split tr.diff-pair', { hasText: 'seventy' });
    assert.match(await pair.locator('td.diff-text').first().innerText(), /const value 70/u);
    assert.match(await pair.locator('td.diff-text').nth(1).innerText(), /const value seventy/u);
    assert.ok(await noHorizontalScroll(page));
    await page.screenshot({ path: join(SHOTS, 'diff-split-light.png') });
    await page.setViewportSize(PHONE);
    await file.locator('table.diff-unified').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Side by side' }).isVisible(), false);
    assert.deepEqual(problems, []);
  });

  it('moves between files and hunks with the keyboard, and follows a link to a file', async () => {
    const { page, problems } = await open();
    await page.goto(url(`/p/alpha/r/${FIRST}/changes`));
    await page.locator('.diff-file').first().waitFor();
    const focused = (): Promise<string> => page.evaluate(() => document.activeElement?.closest('[data-file-key]')?.getAttribute('data-file-key') ?? '');
    await page.keyboard.press(']');
    const first = await focused();
    await page.keyboard.press(']');
    const second = await focused();
    assert.notEqual(first, second);
    await page.keyboard.press('[');
    assert.equal(await focused(), first);
    await page.keyboard.press('n');
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-hunk')), true);
    await page.keyboard.press('p');
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-hunk')), true);
    await page.goto(url(`/p/alpha/r/${FIRST}/changes#file=${encodeURIComponent('src/new.ts')}`));
    await section(page, 'src/new.ts').waitFor();
    await page.waitForFunction(() => document.querySelector('.diff-nav-link[aria-current="location"]') !== null);
    assert.match(await page.locator('.diff-nav-link[aria-current="location"]').innerText(), /src\/new\.ts/u);
    await page.locator('.diff-nav-link', { hasText: 'logo.bin' }).click();
    await page.waitForFunction(() => location.hash.includes('logo.bin'));
    assert.deepEqual(problems, []);
  });

  it('shows a feature by task and says which paths several tasks changed', async () => {
    const { page, problems } = await open();
    await page.goto(url('/p/alpha/changes'));
    await page.getByRole('link', { name: 'feat-one', exact: true }).click();
    await page.locator('.diff-file').first().waitFor();
    assert.equal(new URL(page.url()).pathname, '/p/alpha/f/feat-one/changes');
    assert.deepEqual(await page.locator('.diff-group-head').allInnerTexts(), ['T-001', 'T-002']);
    assert.match(await page.locator('.run-notice').allInnerTexts().then((texts) => texts.join(' ')), /Task T-003 is not in this list/u);
    assert.match(await page.locator('.diff-facts').innerText(), /2 tasks/u);
    assert.deepEqual(await page.locator('.diff-nav-group').allInnerTexts(), ['T-001', 'T-002']);
    assert.deepEqual(problems, []);
  });

  it('offers the changes of a feature on its building step, with their size, and the way back to it', async () => {
    const { page, problems } = await open();
    await page.goto(url('/p/alpha/features/feat-one'));
    const button = page.locator('.view-feature:not([hidden]) a.changes-button');
    await button.waitFor();
    await page.locator('.view-feature:not([hidden]) a.changes-button .diff-plus').waitFor();
    assert.match(await button.innerText(), /^Changes so far\s+\+\d+\s+−\d+/u);
    await button.click();
    await page.locator('.diff-file').first().waitFor();
    assert.equal(new URL(page.url()).pathname, '/p/alpha/f/feat-one/changes');
    await page.getByRole('link', { name: '← Back to the feature' }).click();
    await page.locator('.view-feature:not([hidden]) a.changes-button').waitFor();
    assert.deepEqual(problems.filter((line) => !line.includes('500')), []);
  });

  it('draws hostile paths and text as text, and notes from the hook under their lines', async () => {
    const { page, problems } = await open();
    await page.goto(url('/p/alpha/t/T-002/changes'));
    await page.locator('.diff-file').first().waitFor();
    assert.equal(await page.evaluate(() => 'pwned' in window), false);
    assert.match(await page.locator('.diff-path').first().innerText(), /<img src=x onerror=window\.pwned=1>\.ts/u);
    assert.equal(await page.locator('.diff-file img, .diff-file script').count(), 0);
    assert.match(await page.locator('.diff-text').first().innerText(), /<script>window\.pwned = 1<\/script>/u);
    const path = 'src/<img src=x onerror=window.pwned=1>.ts';
    await page.evaluate(async (file) => {
      const module = '/diff/controller.js';
      const controller: unknown = await import(module);
      const hook: unknown = typeof controller === 'object' && controller !== null ? Reflect.get(controller, 'setDiffAnnotations') : null;
      if (typeof hook !== 'function') {
        throw new Error('the annotation hook is missing');
      }
      Reflect.apply(hook, undefined, [[
        { file, line: 1, label: 'major', text: '<b>looks risky</b> <img src=x onerror=window.pwned=1>' },
        { file, line: 99, label: 'minor', text: 'a line that is not shown' },
      ]]);
    }, path);
    const note = page.locator('tr.diff-note .diff-note-box');
    await note.waitFor();
    assert.match(await note.innerText(), /major\s+<b>looks risky<\/b> <img src=x/u);
    assert.equal(await page.locator('.diff-file b, .diff-file img').count(), 0);
    assert.match(await page.locator('.diff-loose').innerText(), /line 99[\s\S]*minor[\s\S]*a line that is not shown/u);
    assert.equal(await page.evaluate(() => 'pwned' in window), false);
    assert.deepEqual(problems, []);
  });

  it('answers a run without changes and an unknown run in words', async () => {
    const { page, problems } = await open();
    await page.goto(url('/p/alpha/r/worker-2026-12-01T20-00-05-000Z-00000000/changes'));
    await page.getByText(/No run worker-2026-12-01T20-00-05-000Z-00000000/u).waitFor();
    assert.match(await page.locator('.run-notice-bad').innerText(), /RUN_NOT_FOUND/u);
    assert.deepEqual(problems, []);
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`reads well on a phone and a desktop (${scheme})`, async () => {
      const phone = await open({ size: PHONE, scheme });
      await phone.page.goto(url(`/p/alpha/r/${SECOND}/changes#scope=task`));
      await phone.page.waitForFunction(() => document.querySelectorAll('.diff-file').length === 5);
      assert.ok(await noHorizontalScroll(phone.page), 'no horizontal scroll on a phone');
      await phone.page.screenshot({ path: join(SHOTS, `diff-phone-${scheme}.png`) });
      await phone.page.locator('.diff-file', { hasText: 'src/a.ts' }).screenshot({ path: join(SHOTS, `diff-phone-file-${scheme}.png`) });
      const desktop = await open({ scheme });
      await desktop.page.goto(url(`/p/alpha/r/${FIRST}/changes`));
      await section(desktop.page, 'src/a.ts').locator('table').waitFor();
      await desktop.page.screenshot({ path: join(SHOTS, `diff-desktop-${scheme}.png`) });
      assert.deepEqual([...phone.problems, ...desktop.problems], []);
    });
  }
});
