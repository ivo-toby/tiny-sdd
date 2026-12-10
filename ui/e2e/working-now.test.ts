// The part a model works on, in the list under the board of a feature, in a real Chromium: the card in its place among the others, with
// who works, for how long and what happens now; the closed "Watch it work" that opens on the transcript and stays open when the page
// redraws; and the end of the work, which takes the working state away. The daemon runs the stand-in CLI for the parts and the real
// one for `worker events`. Run it with `npm run build && node --test e2e/working-now.test.ts`.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { makeTempDir } from '../dist/testing.js';
import { appendEvents, finishRun, readStep, startRun } from '../dist/tinysdd/run-fixtures.js';
import { REAL_CLI } from '../dist/tinysdd/stub-binary.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const RUN_ID = `worker-${new Date().toISOString().replace(/[:.]/gu, '-')}-abcd1234`;
const APPROVAL = { by: 'ivo', reason: 'brief matches the spec', approvedAt: '2026-12-01T09:30:00.000Z', current: true };
const MINUTES_AGO = 4;

function envelope(waiting: string): string {
  const part = (id: string, order: number, status: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    feature: 'feat-one',
    brief: `briefs/${id}.md`,
    dependsOn: [],
    allow: ['src/a.ts'],
    protect: [],
    status,
    blockedBy: [],
    order,
    dependents: [],
    ...extra,
  });
  const tasks = [part('T-001', 1, 'accepted', { approval: APPROVAL }), part('T-002', 2, 'ready', { approval: APPROVAL, worker: 'qwen' }), part(waiting, 3, 'pending_approval'), part('T-004', 4, 'blocked', { dependsOn: [waiting], blockedBy: [waiting] })];
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks, next: null } });
}

describe('the part a model works on, in a browser', () => {
  let harness: Harness;
  let browser: Browser;
  let folder = '';
  const project = (): string => harness.projectPath('alpha');

  before(async () => {
    folder = makeTempDir();
    writeFileSync(join(folder, 'one.json'), envelope('T-003'));
    harness = await startHarness({ projects: [{ name: 'alpha' }], next: join(folder, 'one.json'), server: { staticRoot: WEB_ROOT, runPoll: { pollMs: 100, maxPollMs: 300 } } });
    harness.stub.set({ passthrough: { 'worker events': REAL_CLI } });
    mkdirSync(join(project(), 'briefs'), { recursive: true });
    for (const id of ['T-001', 'T-002', 'T-003', 'T-004']) {
      writeFileSync(join(project(), 'briefs', `${id}.md`), `# Task ${id}: part ${id}\n\nIt does what ${id} says.\n`);
    }
    const id = `launch-${randomUUID()}`;
    const directory = join(project(), '.tinysdd', 'launches', id);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'request.json'), JSON.stringify({ schemaVersion: 1, id, taskId: 'T-002', worker: 'qwen', workerSource: 'default', requestedAt: new Date(Date.now() - MINUTES_AGO * 60_000).toISOString(), status: 'running', pid: process.pid }));
    startRun(project(), RUN_ID, { events: readStep('src/a.ts'), workerName: 'qwen' });
    touchTasks(project(), 2);
    await eventually(() => {
      const found = harness.hub.get('alpha');
      return found?.available === true && found.state.snapshot().launches.some((launch) => launch.state === 'running' && launch.runId === RUN_ID) && found.state.snapshot().tasks.some((task) => task.title !== null);
    });
    browser = await chromium.launch();
  });

  after(async () => {
    await browser.close();
    await harness.close();
  });

  async function open(): Promise<{ page: Page; problems: string[] }> {
    const context = await browser.newContext({ viewport: DESKTOP, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(`console: ${message.text()} ${message.location().url}`);
      }
    });
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/features/feat-one/build`);
    await page.getByLabel('Access key').fill(harness.key);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.locator('.view-feature:not([hidden]) .turn-list').waitFor();
    return { page, problems };
  }

  it('shows the working part in its place, opens the transcript on request, keeps it open across a redraw, and drops it when the work ends', async () => {
    const { page, problems } = await open();
    const list = page.locator('.view-feature:not([hidden]) .turn-list');
    const working = list.locator('.working-card[data-task="T-002"]');
    await working.waitFor();
    // The part keeps its place between the parts before and after it; a part that waits for another part is a light line.
    assert.deepEqual(await list.locator(':scope > li').evaluateAll((items) => items.map((item) => item.getAttribute('data-task'))), ['T-002', 'T-003', 'T-004']);
    assert.equal(await list.locator('li.wait-row[data-task="T-004"]').count(), 1);
    assert.match(await working.innerText(), /A worker is building this part\./u);
    assert.match(await working.innerText(), /for [34] min/u);
    assert.equal(await working.locator('.board-note, .button').count(), 0, 'no buttons that make no sense while it works');
    assert.equal(await page.locator('.board .chip-live .pulse').count(), 1, 'the live chip pulses');
    const details = working.locator('details.working-watch');
    assert.equal(await details.evaluate((node) => node instanceof HTMLDetailsElement && node.open), false, 'closed at first');
    await working.getByText('Now:').waitFor();
    await working.getByText('Watch it work').click();
    await working.locator('.working-box .ev').first().waitFor();
    const before = await working.locator('.working-box .ev').count();
    assert.ok(before >= 1);
    assert.match((await working.getByRole('link', { name: 'Open the full run' }).getAttribute('href')) ?? '', new RegExp(`/r/${RUN_ID}$`, 'u'));
    // A new snapshot that changes the list: the other card becomes another one, the working card stays the same node, open, with its lines.
    await working.evaluate((node) => {
      node.setAttribute('data-mark', 'same');
    });
    writeFileSync(join(folder, 'two.json'), envelope('T-003').replace('"status":"pending_approval"', '"status":"stale_approval"'));
    harness.stub.set({ replay: { next: join(folder, 'two.json') } });
    touchTasks(project(), 3);
    await page.locator('.working-card[data-task="T-002"][data-mark="same"]').waitFor();
    await eventually(async () => (await list.locator('#card-T-003').innerText()).includes('changed'), 10_000).catch(() => undefined);
    assert.equal(await details.evaluate((node) => node instanceof HTMLDetailsElement && node.open), true, 'still open after the redraw');
    assert.ok((await working.locator('.working-box .ev').count()) >= before, 'the transcript is kept');
    appendEvents(project(), RUN_ID, readStep('tests/a.test.mjs', 2000));
    await eventually(async () => (await working.locator('.working-box .ev').count()) > before, 10_000);
    // The work ends: the run has its outcome and the launch its result, and the working state goes.
    finishRun(project(), RUN_ID, 'completed');
    const launches = join(project(), '.tinysdd', 'launches');
    const found = harness.hub.get('alpha');
    const launch = found?.available === true ? found.state.snapshot().launches.find((candidate) => candidate.state === 'running') : undefined;
    writeFileSync(join(launches, launch?.id ?? '', 'result.json'), JSON.stringify({ ok: true, data: { schemaVersion: 1, runId: RUN_ID, taskId: 'T-002', outcome: 'completed', changedPaths: [], scopeViolations: [] } }));
    touchTasks(project(), 4);
    await working.waitFor({ state: 'detached', timeout: 15_000 });
    assert.deepEqual(problems.filter((problem) => !/\/settings$|\/diff\?/u.test(problem)), []); // no settings service in this rig, and the fixture run has no patch to show
  });
});
