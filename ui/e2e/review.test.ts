// The review loop in a real Chromium: a finished run is reviewed by the fake Pi (no model), findings go back as a
// revision and a second run, and the loop ends at the operator. The `tinysdd` binary is the stub; a small fake CLI
// (`drive-cli.mjs`) plays the CLI's part for the two commands the loop runs: it records the revision in the state the
// stub replays, and it leaves the launch a real `worker start` would. This test plays the worker by writing the run
// folders and the launch results. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { isRecord } from '../dist/result.js';
import { createFakePi } from '../dist/conversations/fake-pi.js';
import { writeRun } from '../dist/review/engine-fixtures.js';
import { createReviewService } from '../dist/review/wiring.js';
import { FIXTURES } from '../dist/tinysdd/stub-binary.js';
import { makeTempDir } from '../dist/testing.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const REVIEW_PROMPT = fileURLToPath(new URL('../dist/review/reviewer-prompt.md', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 400, height: 800 };
const RUN_1 = 'worker-2026-12-01T10-00-05-000Z-aaaaaaaa';
const RUN_2 = 'worker-2026-12-01T10-10-05-000Z-bbbbbbbb';
const APPROVAL = { by: 'ivo', reason: 'brief matches the spec', approvedAt: '2026-12-01T09:30:00.000Z', current: true };
const LABEL = 'tiny-sdd-ui review loop, delegated by ivo';

const DRIVE_CLI = String.raw`#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(readFileSync(join(here, 'drive.json'), 'utf8'));
const argv = process.argv.slice(2);
const flag = (name) => { const hit = argv.find((item) => item.startsWith('--' + name + '=')); return hit === undefined ? undefined : hit.slice(name.length + 3); };
const send = (text) => process.stdout.write(text.trim() + '\n');
if (argv.includes('verify')) {
  const state = JSON.parse(readFileSync(cfg.state, 'utf8'));
  const failed = cfg.verify === 'fail';
  const check = (id, outcome, exitCode, tail) => ({ id, outcome, exitCode, timedOut: false, durationMs: 120, truncated: false, tail });
  const checks = failed ? [check('unit', 'failed', 1, '1 failing: add() sums\n'), check('lint', 'passed', 0, '')] : [check('unit', 'passed', 0, '2 passing\n'), check('lint', 'passed', 0, '')];
  const verification = { verificationId: 'verify-' + Date.now(), runId: flag('run'), status: failed ? 'failed' : 'passed', verifiedAt: new Date().toISOString(), current: true, staleReasons: [], checks };
  state.data.tasks[0].verifications = [verification];
  writeFileSync(cfg.state, JSON.stringify(state));
  const data = { task: flag('id'), runId: flag('run'), verification };
  send(JSON.stringify(failed ? { ok: false, error: { code: 'VERIFY_CHECKS_FAILED', message: 'verification failed: unit (failed)' }, data } : { ok: true, data }));
  process.exitCode = failed ? 1 : 0;
} else if (argv.includes('apply')) {
  const state = JSON.parse(readFileSync(cfg.state, 'utf8'));
  state.data.tasks[0].applied = { runId: flag('run'), appliedAt: new Date().toISOString(), files: 1 };
  writeFileSync(cfg.state, JSON.stringify(state));
  send(readFileSync(cfg.done, 'utf8'));
} else if (argv.includes('review')) {
  const state = JSON.parse(readFileSync(cfg.state, 'utf8'));
  state.data.tasks[0].review = { verdict: flag('verdict'), by: flag('by'), reviewedAt: new Date().toISOString(), current: true };
  writeFileSync(cfg.state, JSON.stringify(state));
  send(readFileSync(cfg.done, 'utf8'));
} else {
  const directory = join(cfg.project, '.tinysdd', 'launches');
  const digit = String(readdirSync(directory).length + 1);
  const id = 'launch-' + [8, 4, 4, 4, 12].map((size) => digit.repeat(size)).join('-');
  mkdirSync(join(directory, id), { recursive: true });
  writeFileSync(join(directory, id, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: flag('task'), worker: 'qwen', requestedAt: new Date().toISOString(), status: 'running', pid: cfg.pid }));
  send(readFileSync(cfg.start, 'utf8').replaceAll('launch-22222222-2222-2222-2222-222222222222', id));
}
`;

function launchId(digit: number): string {
  return `launch-${[8, 4, 4, 4, 12].map((size) => String(digit).repeat(size)).join('-')}`;
}

function stateText(): string {
  const task = { id: 'T-001', feature: 'feat-one', brief: 'briefs/T-001.md', dependsOn: [], allow: ['src/a.ts'], protect: [], status: 'ready', blockedBy: [], order: 1, dependents: [], approval: APPROVAL };
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks: [task], next: { action: 'ready', taskId: 'T-001' } } });
}

interface Rig {
  readonly harness: Harness;
  readonly project: string;
  /** The first worker run ended: its launch and run folder, as the CLI would leave them. */
  firstRunFinishes(): void;
  /** The launch the loop started ends with a completed run built on the previous one. */
  revisionRunFinishes(digit: number, runId: string, base: string): Promise<void>;
  commands(prefix: string): string[];
  /** The controller state changes in a way the page must redraw for (a new `reviewedAt`), as a background update would. */
  redraw(): void;
  open(browser: Browser, size?: { width: number; height: number }): Promise<{ page: Page; problems: string[] }>;
}

async function startRig(marker: string, maxRounds: number, options: { autoAccept?: boolean; verify?: 'pass' | 'fail' } = {}): Promise<Rig> {
  const folder = makeTempDir();
  const stateFile = join(folder, 'state.json');
  writeFileSync(stateFile, stateText());
  const brief = `Make add() work. ${marker}`;
  const harness = await startHarness({
    projects: [{ name: 'alpha' }],
    next: stateFile,
    server: { staticRoot: WEB_ROOT },
    review: ({ hub, dataDir, stub, root }) =>
      createReviewService({
        hub,
        dataDir,
        binaryPath: stub.path,
        reviewer: { provider: 'test', model: 'strong-model', piBin: createFakePi(root) },
        review: { enabled: true, operator: 'ivo', threshold: 'P2', maxRounds, autoAccept: options.autoAccept === true },
        promptFile: REVIEW_PROMPT,
        env: { PATH: process.env['PATH'], HOME: root },
      }),
  });
  const project = harness.projectPath('alpha');
  mkdirSync(join(project, 'briefs'), { recursive: true });
  writeFileSync(join(project, 'briefs', 'T-001.md'), '# Task T-001: add numbers\n\nadd() sums its arguments.\n');
  const driver = join(folder, 'drive-cli.mjs');
  writeFileSync(driver, DRIVE_CLI);
  writeFileSync(join(folder, 'drive.json'), JSON.stringify({ state: stateFile, project, pid: process.pid, done: join(FIXTURES, 'handmade-action-done.json'), start: join(FIXTURES, 'handmade-worker-start.json'), verify: options.verify ?? 'pass' }));
  harness.stub.set({ passthrough: { 'task review': driver, 'worker start': driver, 'task verify': driver, 'task apply': driver } });
  let counter = 100;
  const touch = (): void => {
    counter += 1;
    touchTasks(project, counter);
  };
  const writeLaunch = (digit: number, runId: string): void => {
    const directory = join(project, '.tinysdd', 'launches', launchId(digit));
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id: launchId(digit), taskId: 'T-001', worker: 'qwen', requestedAt: new Date().toISOString(), status: 'running', pid: process.pid }));
    writeFileSync(join(directory, 'result.json'), JSON.stringify({ ok: true, data: { schemaVersion: 1, runId, taskId: 'T-001', outcome: 'completed', changedPaths: [], scopeViolations: [] } }));
    touch();
  };
  return {
    harness,
    project,
    firstRunFinishes() {
      writeRun(project, RUN_1, 'T-001', { brief });
      writeLaunch(1, RUN_1);
    },
    async revisionRunFinishes(digit, runId, base) {
      const request = join(project, '.tinysdd', 'launches', launchId(digit), 'request.json');
      await eventually(() => existsSync(request), 20_000);
      writeRun(project, runId, 'T-001', { baseRunId: base, brief });
      writeLaunch(digit, runId);
    },
    redraw() {
      const state: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (!isRecord(state) || !isRecord(state['data']) || !Array.isArray(state['data']['tasks'])) {
        throw new Error('unexpected state file');
      }
      const task: unknown = state['data']['tasks'][0];
      if (!isRecord(task) || !isRecord(task['review'])) {
        throw new Error('the task has no review yet');
      }
      task['review']['reviewedAt'] = new Date(Date.now() + 1000).toISOString();
      writeFileSync(stateFile, JSON.stringify(state));
      touch();
    },
    commands: (prefix) =>
      harness.stub
        .calls()
        .map((call) => call.slice(3).join(' '))
        .filter((line) => line.startsWith(prefix)),
    async open(browser, size = DESKTOP) {
      const context = await browser.newContext({ viewport: size, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error') {
          problems.push(`console: ${message.text()}`);
        }
      });
      await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha`);
      await page.getByLabel('Access key').fill(harness.key);
      await page.getByRole('button', { name: 'Log in' }).click();
      await page.locator('.turn').waitFor();
      return { page, problems };
    },
  };
}

function row(page: Page): ReturnType<Page['locator']> {
  return page.locator('table.task-table tr', { hasText: 'T-001' });
}

/** Moves to a view of the project by its address; the page keeps its state on the daemon. */
async function goTo(page: Page, view: 'inbox' | 'tasks'): Promise<void> {
  const url = new URL(page.url());
  await page.goto(`${url.origin}/p/alpha${view === 'inbox' ? '' : '/tasks'}`);
  await page.locator('.view:not([hidden]) h1.view-title').waitFor();
}

describe('the review loop in a browser', () => {
  const rigs: Rig[] = [];
  let browser: Browser | undefined;

  const chromiumOnce = async (): Promise<Browser> => {
    browser ??= await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
    return browser;
  };

  after(async () => {
    await browser?.close();
    for (const rig of rigs) {
      await rig.harness.close();
    }
  });

  it('reviews a finished run, sends the findings back as a revision, reviews the new run clean and asks the operator to accept', async () => {
    const rig = await startRig('@@findings-then-clean @@slow', 3);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();

    // Round 1 runs: the row says so, and the task panel shows the reviewer at work with the loop's Stop button.
    await goTo(page, 'tasks');
    await row(page).getByText('in review, round 1').waitFor();
    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    const section = page.locator('section[aria-label="Review loop"]');
    await section.getByRole('button', { name: 'Stop review loop' }).waitFor();
    await section.locator('.review-live .msg-tool', { hasText: 'read' }).waitFor();
    await page.screenshot({ path: join(SHOTS, 'review-loop-live.png') });

    // Findings at or above P2 go back: the revision is recorded with the delegated label, the worker restarts on the reviewed run.
    await row(page).getByText('revision running').waitFor();
    await section.locator('details.review-round', { hasText: 'Round 1' }).locator('.finding-title', { hasText: 'Off by one in add()' }).waitFor();
    await eventually(() => rig.commands('task review').some((line) => line.includes('--verdict=revision') && line.includes(`--by=${LABEL}`)));
    await eventually(() => rig.commands('worker start').some((line) => line.includes('--task=T-001') && line.includes(`--base-run=${RUN_1}`)));
    assert.ok(existsSync(join(rig.project, 'docs', 'reviews', 'T-001', 'round-1.md')), 'the report is in the project');

    // The revision run ends; round 2 is clean; the operator is asked, nothing was accepted.
    await rig.revisionRunFinishes(2, RUN_2, RUN_1);
    await goTo(page, 'inbox');
    const turn = page.locator('#card-T-001');
    await turn.getByRole('heading', { name: 'Part 1 of 1 is built and reviewed' }).waitFor();
    await turn.getByRole('button', { name: 'OK: take it into the project' }).waitFor();
    await turn.getByText('All 2 checks pass, run again after the worker finished.').waitFor();
    await turn.getByText(/The reviewer found nothing serious in 2 rounds/u).waitFor();
    await goTo(page, 'tasks');
    await row(page).getByText('review clean: accept').waitFor();
    assert.deepEqual(rig.commands('task verify'), [`task verify --id=T-001 --run=${RUN_2}`], 'the clean run, and only that one, was verified');
    assert.equal(rig.commands('task review').filter((line) => line.includes('--verdict=accepted')).length, 0, 'the loop never accepts here');
    assert.equal(rig.commands('task apply').length, 0, 'the loop never applies here');

    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    // The panel lists both rounds, with classes, file:line and the rendered report.
    const first = section.locator('details.review-round', { hasText: 'Round 1' });
    if (!(await first.evaluate((node) => node instanceof HTMLDetailsElement && node.open))) {
      await first.locator('summary').click();
    }
    await first.locator('.pill-class-P1').first().waitFor();
    await first.locator('.finding-where', { hasText: 'src/a.ts:3' }).waitFor();
    await first.locator('.review-report .md').waitFor();
    await section.locator('details.review-round', { hasText: 'Round 2' }).getByText('no findings').waitFor();
    assert.equal(await section.locator('details.review-round').count(), 2);
    await page.screenshot({ path: join(SHOTS, 'review-loop-clean.png') });
    await page.setViewportSize(PHONE);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, 'no sideways scroll on a phone');
    assert.deepEqual(problems, []);
  });

  it('verifies a clean run and accepts it by itself when every check passed and auto-accept is on', async () => {
    const rig = await startRig('@@clean', 3, { autoAccept: true, verify: 'pass' });
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    await eventually(() => rig.commands('task review').some((line) => line.includes('--verdict=accepted')), 30_000);
    const lines = rig.harness.stub.calls().map((call) => call.slice(3).join(' ')).filter((line) => /^task (verify|apply|review)/u.test(line));
    assert.deepEqual(lines.map((line) => line.split(' ').slice(0, 2).join(' ')), ['task verify', 'task apply', 'task review'], 'verify, then apply, then accepted');
    assert.equal(lines[1]?.includes(`--run=${RUN_1}`), true);
    assert.equal(lines[2]?.includes(`--by=${LABEL}`), true);
    assert.equal(lines[2].includes('--evidence=docs/reviews/T-001/round-1.md'), true);
    await page.locator('#card-T-001').waitFor({ state: 'detached' });
    await goTo(page, 'tasks');
    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    const run = page.locator('aside.task-dialog tr', { hasText: RUN_1.slice(0, 20) }).first();
    await run.getByText('checks passed').waitFor();
    await run.getByText('current').waitFor();
    await run.locator('summary', { hasText: '2 checks' }).click();
    await run.getByText('2 passing').waitFor();
    // A background update redraws the panel: what the operator opened must stay open (this was the flaky part of this test:
    // the daemon's refresh after the loop's own `task review` could land after the click and close the disclosure).
    await run.evaluate((node) => {
      node.setAttribute('data-before-redraw', '1');
    });
    rig.redraw();
    await eventually(async () => (await page.locator('aside.task-dialog tr[data-before-redraw]').count()) === 0, 10_000);
    await run.getByText('2 passing').waitFor({ timeout: 2000 });
    await page.screenshot({ path: join(SHOTS, 'review-verified.png') });
    assert.deepEqual(problems, []);
  });

  it('stops at the operator, accepting nothing, when a check fails', async () => {
    const rig = await startRig('@@clean', 3, { autoAccept: true, verify: 'fail' });
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    const turn = page.locator('#card-T-001');
    await turn.getByRole('heading', { name: 'Part 1 of 1 is built and reviewed' }).waitFor();
    await turn.getByText('1 of 2 checks fail after the worker finished: unit.').waitFor();
    assert.equal(rig.commands('task apply').length, 0);
    assert.equal(rig.commands('task review').length, 0);
    assert.equal(rig.commands('task verify').length, 1);
    await goTo(page, 'tasks');
    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    const run = page.locator('aside.task-dialog tr', { hasText: RUN_1.slice(0, 20) }).first();
    await run.getByText('checks failed').waitFor();
    await run.locator('summary', { hasText: '2 checks' }).click();
    await run.getByText('1 failing: add() sums').waitFor();
    await page.screenshot({ path: join(SHOTS, 'review-verify-failed.png') });
    assert.deepEqual(problems, []);
  });

  it('shows the findings of a review round in the diff of its run, each at its place, and a toggle hides them', async () => {
    const rig = await startRig('@@findings-places', 1);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    await goTo(page, 'tasks');
    await row(page).getByText('round limit reached').waitFor();
    await page.goto(`http://127.0.0.1:${String(rig.harness.port)}/p/alpha/r/${RUN_1}/changes`);
    const file = page.locator('section.diff-file', { hasText: 'src/a.ts' });
    await file.waitFor();
    // A finding with a line that is on the page sits under that line, labelled with its class.
    const underLine = file.locator('tr.diff-note .diff-note-box', { hasText: 'F2 Name' });
    await underLine.locator('.diff-note-label', { hasText: 'P4' }).waitFor();
    // One whose line is not shown is listed at the top of its file with its line; one without a line sits at the top too.
    await file.locator('.diff-loose-item', { hasText: 'line 3' }).getByText('F1 Off by one in add()').waitFor();
    const top = file.locator('.diff-file-notes .diff-note-box', { hasText: 'F3 Missing tests' });
    await top.locator('.diff-note-label', { hasText: 'P2' }).waitFor();
    // One without a file is in a list above the diff.
    const unplaced = page.locator('[data-key="diff-unplaced"]');
    await unplaced.locator('.diff-note-box', { hasText: 'F4 Brief not followed' }).waitFor();
    assert.equal(await unplaced.locator('.diff-note-box').count(), 1);
    assert.ok((await file.evaluate((node) => node.getBoundingClientRect().top)) > (await unplaced.evaluate((node) => node.getBoundingClientRect().top)), 'the list is above the files');
    await page.screenshot({ path: join(SHOTS, 'diff-findings.png') });
    // The toggle hides every finding, and shows them again.
    const toggle = page.getByRole('button', { name: 'Review findings (4)' });
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    await toggle.click();
    await page.locator('.diff-note-box').first().waitFor({ state: 'detached' });
    assert.equal(await unplaced.count(), 0);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await toggle.click();
    await unplaced.waitFor();
    assert.equal(await page.locator('.diff-note-box').count(), 4);
    assert.deepEqual(problems, []);
  });

  it('shows no finding toggle for a run that has no review round', async () => {
    const rig = await startRig('@@clean', 1);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    writeRun(rig.project, RUN_2, 'T-001', {});
    await page.goto(`http://127.0.0.1:${String(rig.harness.port)}/p/alpha/r/${RUN_2}/changes`);
    await page.locator('section.diff-file', { hasText: 'src/a.ts' }).waitFor();
    assert.equal(await page.getByRole('button', { name: /Review findings/u }).count(), 0);
    assert.equal(await page.locator('.diff-note-box').count(), 0);
    assert.deepEqual(problems, []);
  });

  it('stops at the round limit with the open findings', async () => {
    const rig = await startRig('@@findings-always', 2);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    await goTo(page, 'tasks');
    await row(page).getByText('revision running').waitFor();
    await rig.revisionRunFinishes(2, RUN_2, RUN_1);
    await goTo(page, 'inbox');
    const turn = page.locator('#card-T-001');
    await turn.getByRole('heading', { name: 'Part 1 of 1: the review needs your decision' }).waitFor();
    await turn.getByText(/after 2 rounds, the most you allowed/u).waitFor();
    assert.deepEqual(await turn.locator('.card-buttons button, .card-buttons a').allInnerTexts(), ['Send it back with a remark…', 'OK anyway: take it into the project', 'Look at the changes']);
    await goTo(page, 'tasks');
    await row(page).getByText('round limit reached').waitFor();
    assert.equal(rig.commands('task review').filter((line) => line.includes('--verdict=revision')).length, 1, 'one revision: the last round only reports');
    assert.deepEqual(problems, []);
  });

  it('stops a running review from the page and hands the task back', async () => {
    const rig = await startRig('@@hang', 3);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    await goTo(page, 'tasks');
    await row(page).getByText('in review, round 1').waitFor();
    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    const section = page.locator('section[aria-label="Review loop"]');
    await section.locator('.review-live .msg-tool', { hasText: 'read' }).waitFor();
    await section.getByRole('button', { name: 'Stop review loop' }).click();
    await section.getByRole('button', { name: 'Stop review loop' }).waitFor({ state: 'detached' });
    await row(page).getByText('in review, round 1').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Close' }).click();
    await goTo(page, 'inbox');
    await page.locator('#card-T-001').getByRole('heading', { name: 'Part 1 of 1 is built' }).waitFor();
    assert.equal(rig.commands('task review').length, 0, 'a stopped review records nothing');
    assert.ok(readFileSync(join(rig.project, '.tinysdd', 'launches', launchId(1), 'request.json'), 'utf8').length > 0);
    assert.deepEqual(problems, []);
  });
});
