// The task actions in a real Chromium: one task goes from "waits for approval" to "accepted" and its feature
// is accepted, every step by a button of the page. The `tinysdd` binary is the stub: it answers the action
// commands with recorded output, and this test plays the CLI's part by switching the state it replays and by
// writing the launch files a real worker start would leave. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { makeTempDir } from '../dist/testing.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
const NEW_LAUNCH = 'launch-22222222-2222-2222-2222-222222222222';
const DONE_LAUNCH = 'launch-33333333-3333-3333-3333-333333333333';
const APPROVAL = { by: 'ivo', reason: 'brief matches the spec', approvedAt: '2026-12-01T09:30:00.000Z', current: true };
const APPLIED = { runId: RUN, appliedAt: '2026-12-01T10:06:00.000Z', files: 2 };
const REVIEW = { verdict: 'accepted', by: 'ivo', reviewedAt: '2026-12-01T10:20:00.000Z', current: true };

function state(status: string, extra: Record<string, unknown>, next: boolean): string {
  const task = { id: 'T-001', feature: 'feat-one', brief: 'briefs/T-001.md', dependsOn: [], allow: ['src/a.ts'], protect: ['src/core.ts'], status, blockedBy: [], order: 1, dependents: [], ...extra };
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks: [task], next: next ? { action: 'ready', taskId: 'T-001' } : null } });
}

const STATES: Readonly<Record<string, string>> = {
  waiting: state('pending_approval', {}, false),
  approved: state('ready', { approval: APPROVAL }, true),
  applied: state('ready', { approval: APPROVAL, applied: APPLIED }, false),
  accepted: state('accepted', { approval: APPROVAL, applied: APPLIED, review: REVIEW }, false),
};

function writeLaunch(project: string, id: string, requestedAt: string, result: object | null): void {
  const directory = join(project, '.tinysdd', 'launches', id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'T-001', worker: 'qwen', requestedAt, status: 'running', pid: process.pid }));
  if (result !== null) {
    writeFileSync(join(directory, 'result.json'), JSON.stringify(result));
  }
}

describe('task actions in a browser', () => {
  let harness: Harness;
  let browser: Browser;
  let folder = '';
  let counter = 10;
  const project = (): string => harness.projectPath('alpha');

  /** The CLI changes the project; the stub replays that state and the watcher reports the change. */
  function projectBecomes(name: string, usage = 'usage-report.json'): void {
    const file = join(folder, `${name}.json`);
    writeFileSync(file, STATES[name] ?? '');
    harness.stub.set({ replay: { next: file, 'usage report': usage } });
    counter += 1;
    touchTasks(project(), counter);
  }

  /** The commands the page ran against the project, one line each, without the `--json --project PATH` prefix. */
  function commands(prefix: string): string[] {
    return harness
      .stub
      .calls()
      .map((call) => call.slice(3).join(' '))
      .filter((line) => line.startsWith(prefix));
  }

  before(async () => {
    folder = makeTempDir();
    writeFileSync(join(folder, 'waiting.json'), STATES['waiting'] ?? '');
    harness = await startHarness({ projects: [{ name: 'alpha' }], next: join(folder, 'waiting.json'), server: { staticRoot: WEB_ROOT } });
    mkdirSync(join(project(), 'briefs'), { recursive: true });
    writeFileSync(join(project(), 'briefs', 'T-001.md'), '# Task T-001: validate reservations\n\nKeep the public API stable.\n');
    touchTasks(project(), 1);
    await eventually(() => {
      const found = harness.hub.get('alpha');
      return found?.available === true && found.state.snapshot().tasks.some((task) => task.title !== null);
    });
    mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch();
  });

  after(async () => {
    await browser.close();
    await harness.close();
  });

  async function logIn(page: Page): Promise<void> {
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha`);
    await page.getByLabel('Access key').fill(harness.key);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.locator('.turn').waitFor();
  }

  function item(page: Page, title: string): Locator {
    return page.locator('.turn-item', { hasText: title });
  }

  it('walks one task from waiting for approval to an accepted feature, one confirmed button at a time', async () => {
    const context = await browser.newContext({ viewport: DESKTOP, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(`console: ${message.text()}`);
      }
    });
    await logIn(page);
    const turn = page.locator('.turn');

    // 1. Approve: the form shows what the approval binds, the command is behind "show cli", nothing runs until Confirm.
    const approve = item(page, 'Approve task T-001');
    assert.equal(await approve.locator('.command').isVisible(), false, 'the command starts collapsed');
    await approve.getByRole('button', { name: 'show cli' }).click();
    await approve.getByText('tinysdd --project').waitFor();
    assert.match(await approve.innerText(), /task approve --id T-001 --by <you> --reason "<why>"/);
    await approve.getByRole('button', { name: 'Approve…' }).click();
    const form = approve.getByRole('form', { name: 'Approve task' });
    await form.getByText('Brief: briefs/T-001.md').waitFor();
    await form.getByText('Allowed paths: src/a.ts').waitFor();
    assert.equal(await form.getByLabel('Your name').inputValue(), '', 'the page never invents who you are');
    await page.screenshot({ path: join(SHOTS, 'actions-approve-light-desktop.png'), fullPage: true });
    await page.setViewportSize(PHONE);
    await page.screenshot({ path: join(SHOTS, 'actions-approve-light-phone.png'), fullPage: true });
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, 'the form fits a phone');
    await page.setViewportSize(DESKTOP);
    await form.getByRole('button', { name: 'Approve task' }).click();
    await form.getByText('Your name is required.').waitFor();
    await form.getByLabel('Your name').fill('ivo');
    assert.equal(await form.getByLabel('Note for the record').inputValue(), 'Brief, checks and allowed paths read and agreed.', 'the note is filled in, so the operator does not have to invent one');
    await form.getByLabel('Note for the record').fill('');
    await form.getByRole('button', { name: 'Approve task' }).click();
    await form.getByText('Note for the record is required.').waitFor();
    assert.deepEqual(commands('task approve'), [], 'an incomplete form runs nothing');

    // A CLI refusal shows at the button, with its code, and keeps what was typed.
    await form.getByLabel('Note for the record').fill('brief matches the spec');
    harness.stub.set({ mode: 'error', errorCode: 'APPROVAL_STALE' });
    await form.getByRole('button', { name: 'Approve task' }).click();
    await form.getByText('stub says APPROVAL_STALE (APPROVAL_STALE)').waitFor();
    assert.equal(await form.getByLabel('Note for the record').inputValue(), 'brief matches the spec');
    harness.stub.set({ mode: 'replay' });

    // While it runs the button is disabled and says so; one click sends one command.
    harness.stub.set({ delayMs: 600 });
    await form.getByRole('button', { name: 'Approve task' }).click();
    const working = form.getByRole('button', { name: 'Working…' });
    await working.waitFor();
    assert.equal(await working.isDisabled(), true);
    await page.locator('.action-notice', { hasText: 'Approved T-001 as ivo.' }).waitFor();
    harness.stub.set({ delayMs: 0 });
    assert.equal(commands('task approve').filter((line) => line.includes('--by=ivo')).length, 2, 'the refused try and the accepted one, nothing more');
    assert.equal(commands('task approve').at(-1), 'task approve --id=T-001 --by=ivo --reason=brief matches the spec');
    assert.deepEqual(commands('worker start'), [], 'approving starts no worker');

    // 2. Start: the next item appears by itself, and the name is remembered for the next form.
    projectBecomes('approved');
    const start = item(page, 'Start a worker for T-001');
    await start.waitFor();
    await start.getByRole('button', { name: 'Start worker' }).click();
    await page.locator('.action-notice', { hasText: 'Started a worker for T-001.' }).getByText('Warning from tinysdd: run_checks unavailable: no sandbox').waitFor();
    assert.deepEqual(commands('worker start'), ['worker start --task=T-001']);

    // The launch the CLI would have left: working, then the page offers Stop in the task view.
    writeLaunch(project(), NEW_LAUNCH, new Date().toISOString(), null);
    touchTasks(project(), (counter += 1));
    await turn.getByText('Nothing waits for you.').waitFor();
    await page.getByRole('navigation', { name: 'Project views' }).getByRole('link', { name: /^Tasks/ }).click();
    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    const detail = page.locator('aside.task-dialog');
    const stop = detail.getByRole('button', { name: 'Stop worker…' });
    await stop.click();
    await detail.getByText('The run ends with the outcome stopped; its evidence and candidate are kept.').waitFor();
    await detail.getByRole('button', { name: 'Stop worker', exact: true }).click();
    await page.locator('.action-notice', { hasText: 'Stopped the worker of T-001.' }).waitFor();
    assert.deepEqual(commands('worker stop'), [`worker stop --id=${NEW_LAUNCH} --wait-ms=15000`]);

    // A launch that ended at once says what the launcher said, in the task view and on the next start item.
    writeLaunch(project(), NEW_LAUNCH, new Date(Date.now() - 1000).toISOString(), { ok: false, error: { code: 'WORKER_STOPPED', message: 'worker was stopped by the operator' } });
    projectBecomes('approved');
    await detail.getByText('worker was stopped by the operator').waitFor();
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha`);
    await item(page, 'Start a worker for T-001').getByText('The last launch ended with WORKER_STOPPED: worker was stopped by the operator').waitFor();

    // 3. Apply: a finished, completed launch offers the run.
    writeLaunch(project(), DONE_LAUNCH, new Date().toISOString(), { ok: true, data: { schemaVersion: 1, runId: RUN, taskId: 'T-001', outcome: 'completed', changedPaths: [], scopeViolations: [] } });
    touchTasks(project(), (counter += 1));
    const apply = item(page, 'Apply the finished run of T-001');
    await apply.waitFor();
    await apply.getByRole('button', { name: 'Apply run…' }).click();
    const applyForm = apply.getByRole('form', { name: 'Apply run to the project' });
    assert.equal(await applyForm.getByLabel('Your name').inputValue(), 'ivo', 'the name typed before is offered, not forced');
    await applyForm.getByText(`Run ${RUN} by worker qwen`).waitFor();
    await applyForm.getByRole('button', { name: 'Apply run to the project' }).click();
    await page.locator('.action-notice', { hasText: 'Applied the run of T-001 as ivo.' }).waitFor();
    assert.deepEqual(commands('task apply'), [`task apply --id=T-001 --run=${RUN} --by=ivo`]);

    // 4. Review: verdict, evidence file and name; an accepted verdict says it binds the files.
    projectBecomes('applied');
    mkdirSync(join(project(), 'docs', 'reviews', 'T-001'), { recursive: true });
    for (const name of ['round-1.md', 'round-2.md']) {
      writeFileSync(join(project(), 'docs', 'reviews', 'T-001', name), `# Review of T-001, ${name}\n`);
    }
    const review = item(page, 'Review the applied run of T-001');
    await review.waitFor();
    await review.getByRole('button', { name: 'Review…' }).click();
    const reviewForm = review.getByRole('form', { name: 'Record verdict' });
    await reviewForm.getByText('An accepted verdict binds the allowed files as they are now: src/a.ts').waitFor();
    await reviewForm.getByRole('button', { name: 'Record verdict' }).click();
    await reviewForm.getByText('Choose a verdict.').waitFor();
    await reviewForm.getByLabel('Verdict').selectOption('accepted');
    const notes = reviewForm.getByLabel('Review notes file');
    await eventually(async () => (await notes.inputValue()) === 'docs/reviews/T-001/round-2.md');
    // Typing narrows the suggestions, and choosing one with the keyboard (or a click) fills the field; a path outside the list can still be typed.
    await notes.fill('');
    await notes.pressSequentially('round-1');
    const options = reviewForm.getByRole('listbox', { name: 'Matching project files' }).getByRole('option');
    await options.first().waitFor();
    await eventually(async () => (await options.allTextContents()).join() === 'docs/reviews/T-001/round-1.md');
    await notes.press('ArrowDown');
    // The open list must belong to the theme and be readable in both; the theme attribute is switched without touching the focus.
    for (const theme of ['dark', 'light']) {
      await page.evaluate((name) => {
        document.documentElement.setAttribute('data-theme', name);
      }, theme);
      await review.screenshot({ path: join(SHOTS, `actions-suggestions-${theme}.png`) });
    }
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
    });
    assert.equal(await notes.getAttribute('aria-activedescendant'), await options.first().getAttribute('id'));
    await notes.press('Enter');
    assert.equal(await reviewForm.locator('.suggest-option').count(), 1);
    await options.first().waitFor({ state: 'hidden' });
    assert.equal(await notes.inputValue(), 'docs/reviews/T-001/round-1.md');
    await notes.fill('');
    await notes.pressSequentially('round-2');
    await options.first().waitFor();
    await eventually(async () => (await options.allTextContents()).join() === 'docs/reviews/T-001/round-2.md');
    await options.first().click();
    assert.equal(await notes.inputValue(), 'docs/reviews/T-001/round-2.md');
    await notes.fill('docs/reviews/T-001.md');
    await reviewForm.getByRole('button', { name: 'Record verdict' }).click();
    await page.locator('.action-notice', { hasText: 'Recorded the review of T-001 as ivo.' }).waitFor();
    assert.deepEqual(commands('task review'), ['task review --id=T-001 --verdict=accepted --evidence=docs/reviews/T-001.md --by=ivo']);

    // 5. Accept the feature once every task is accepted.
    projectBecomes('accepted');
    const feature = item(page, 'Feature feat-one is ready to accept');
    await feature.waitFor();
    await feature.getByRole('button', { name: 'Accept feature…' }).click();
    const featureForm = feature.getByRole('form', { name: 'Accept feature' });
    await featureForm.getByText('Accepted tasks: T-001').waitFor();
    await featureForm.getByLabel('Note for the record').fill('all slices accepted');
    await featureForm.getByRole('button', { name: 'Accept feature', exact: true }).click();
    await page.locator('.action-notice', { hasText: 'Accepted the feature as ivo.' }).waitFor();
    assert.deepEqual(commands('feature accept'), ['feature accept --feature=feat-one --by=ivo --reason=all slices accepted']);
    projectBecomes('accepted', 'handmade-usage-report-accepted.json');
    await turn.getByText('Nothing waits for you.').waitFor();

    await page.getByRole('button', { name: 'Dismiss' }).click();
    assert.equal(await page.locator('.action-notice').count(), 0);
    problems.splice(0, problems.length, ...problems.filter((problem) => !problem.includes('status of 422')));
    assert.deepEqual(problems, [], 'no console error, page error or CSP violation');
    await context.close();
  });
});
