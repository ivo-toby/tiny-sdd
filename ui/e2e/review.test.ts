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
if (argv.includes('review')) {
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
  open(browser: Browser, size?: { width: number; height: number }): Promise<{ page: Page; problems: string[] }>;
}

async function startRig(marker: string, maxRounds: number): Promise<Rig> {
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
        review: { enabled: true, operator: 'ivo', threshold: 'P2', maxRounds },
        promptFile: REVIEW_PROMPT,
        env: { PATH: process.env['PATH'], HOME: root },
      }),
  });
  const project = harness.projectPath('alpha');
  mkdirSync(join(project, 'briefs'), { recursive: true });
  writeFileSync(join(project, 'briefs', 'T-001.md'), '# Task T-001: add numbers\n\nadd() sums its arguments.\n');
  const driver = join(folder, 'drive-cli.mjs');
  writeFileSync(driver, DRIVE_CLI);
  writeFileSync(join(folder, 'drive.json'), JSON.stringify({ state: stateFile, project, pid: process.pid, done: join(FIXTURES, 'handmade-action-done.json'), start: join(FIXTURES, 'handmade-worker-start.json') }));
  harness.stub.set({ passthrough: { 'task review': driver, 'worker start': driver } });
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
  return page.locator('tr', { hasText: 'T-001' });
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
    const turn = page.locator('.turn-item', { hasText: 'Review finished clean after 2 rounds: accept?' });
    await turn.waitFor();
    await turn.getByRole('button', { name: 'Apply run…' }).waitFor();
    await row(page).getByText('review clean: accept').waitFor();
    assert.equal(rig.commands('task review').filter((line) => line.includes('--verdict=accepted')).length, 0, 'the loop never accepts here');
    assert.equal(rig.commands('task apply').length, 0, 'the loop never applies here');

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

  it('stops at the round limit with the open findings', async () => {
    const rig = await startRig('@@findings-always', 2);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    await row(page).getByText('revision running').waitFor();
    await rig.revisionRunFinishes(2, RUN_2, RUN_1);
    const turn = page.locator('.turn-item', { hasText: 'Round limit reached for T-001 after 2 rounds' });
    await turn.waitFor();
    await turn.getByText('1 finding at or above P2 still open').waitFor();
    await row(page).getByText('round limit reached').waitFor();
    assert.equal(rig.commands('task review').filter((line) => line.includes('--verdict=revision')).length, 1, 'one revision: the last round only reports');
    assert.deepEqual(problems, []);
  });

  it('stops a running review from the page and hands the task back', async () => {
    const rig = await startRig('@@hang', 3);
    rigs.push(rig);
    const { page, problems } = await rig.open(await chromiumOnce());
    rig.firstRunFinishes();
    await row(page).getByText('in review, round 1').waitFor();
    await page.locator('a.task-link', { hasText: 'T-001' }).click();
    const section = page.locator('section[aria-label="Review loop"]');
    await section.locator('.review-live .msg-tool', { hasText: 'read' }).waitFor();
    await section.getByRole('button', { name: 'Stop review loop' }).click();
    await section.getByRole('button', { name: 'Stop review loop' }).waitFor({ state: 'detached' });
    await row(page).getByText('in review, round 1').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Close' }).click();
    await page.locator('.turn-item', { hasText: 'Apply the finished run of T-001' }).waitFor();
    assert.equal(rig.commands('task review').length, 0, 'a stopped review records nothing');
    assert.ok(readFileSync(join(rig.project, '.tinysdd', 'launches', launchId(1), 'request.json'), 'utf8').length > 0);
    assert.deepEqual(problems, []);
  });
});
