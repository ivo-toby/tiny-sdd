// The one-click actions of the Inbox in a real Chromium: go (approve, then start), OK (apply, then accepted), send back
// with a remark, the failure between the two steps of each, the smaller choices, and the feature. The `tinysdd` binary is
// the stub: it answers the action commands with recorded output, and these tests play the CLI's part by switching the
// state it replays and by writing the launch files a real worker start would leave. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { eventually, startHarness, touchTasks, type Harness } from '../dist/api/harness.js';
import { makeTempDir } from '../dist/testing.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url));
const DESKTOP = { width: 1280, height: 900 };
const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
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
    harness = await startHarness({ projects: [{ name: 'alpha', withRun: true }], next: join(folder, 'waiting.json'), server: { staticRoot: WEB_ROOT } });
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
    await page.goto(`http://127.0.0.1:${String(harness.port)}/p/alpha/inbox`);
    await page.getByLabel('Access key').fill(harness.key);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.locator('.view-inbox .turn').waitFor();
  }

  async function openCard(named = true): Promise<{ page: Page; card: ReturnType<Page['locator']>; problems: string[]; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: DESKTOP, reducedMotion: 'reduce' });
    if (named) {
      // The name typed on an earlier visit is kept in this browser.
      await context.addInitScript(() => {
        window.localStorage.setItem('tiny-sdd-ui.operator', 'ivo');
      });
    }
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(`console: ${message.text()}`);
      }
    });
    await logIn(page);
    return { page, card: page.locator('#card-T-001'), problems, close: () => context.close() };
  }

  /** The run of the worker is over: a launch that completed, as the CLI leaves it. */
  function workerFinishes(): void {
    writeLaunch(project(), DONE_LAUNCH, new Date().toISOString(), { ok: true, data: { schemaVersion: 1, runId: RUN, taskId: 'T-001', outcome: 'completed', changedPaths: [], scopeViolations: [] } });
  }

  const noise = (problems: readonly string[]): string[] => problems.filter((problem) => !problem.includes('status of 422'));

  it('says go with one click: the name is asked once, then the part is approved and the worker starts', async () => {
    projectBecomes('waiting');
    const { page, card, problems, close } = await openCard(false);
    await card.getByRole('heading', { name: 'Part 1 of 1: validate reservations' }).waitFor();
    assert.equal(await card.locator('.task-id').innerText(), 'T-001', 'the id is a small label, not part of the title');
    await card.getByText('What gets built').waitFor();
    const go = card.getByRole('button', { name: 'Go: build this part' });
    // No name is known: the click opens the fields and sends nothing.
    await go.click();
    await card.getByText('Your name is required.').waitFor();
    assert.deepEqual(commands('task approve'), [], 'a missing name runs nothing');
    const name = card.getByLabel('Your name');
    assert.equal(await name.inputValue(), '', 'the page never invents who you are');
    await name.fill('ivo');
    // A CLI refusal shows at the card, with its code, and keeps what was typed.
    harness.stub.set({ mode: 'error', errorCode: 'APPROVAL_STALE' });
    await go.click();
    await card.getByText('stub says APPROVAL_STALE (APPROVAL_STALE)').waitFor();
    assert.equal(await name.inputValue(), 'ivo');
    harness.stub.set({ mode: 'replay' });
    // While it runs the button says so and is disabled; one click sends one command of each kind.
    harness.stub.set({ delayMs: 600 });
    await go.click();
    const working = card.getByRole('button', { name: 'Working…' }).first();
    await working.waitFor();
    assert.equal(await working.isDisabled(), true);
    await page.locator('.action-notice', { hasText: 'Approved and started the worker for T-001.' }).waitFor();
    harness.stub.set({ delayMs: 0 });
    assert.deepEqual(commands('task approve').at(-1), 'task approve --id=T-001 --by=ivo --reason=Brief, checks and allowed paths read and agreed.');
    assert.equal(commands('worker start').at(-1), 'worker start --task=T-001 --worker=qwen');
    // The CLI's warnings are behind a closed disclosure, not in the operator's face.
    const notes = page.locator('.action-notice details');
    assert.equal(await notes.getByText('run_checks unavailable: no sandbox').isVisible(), false);
    await notes.getByText(/^\d+ technical notes?$/u).click();
    await notes.getByText('run_checks unavailable: no sandbox').waitFor();
    // The next time the name is known and the line says what will be recorded.
    projectBecomes('waiting');
    await card.getByText(/^as ivo · note “Brief, checks and allowed paths read and agreed\.” · change/u).waitFor();
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('shows a failure between approve and start as exactly that, and its retry does not approve again', async () => {
    projectBecomes('waiting');
    const before = commands('task approve').length;
    const { page, card, problems, close } = await openCard();
    harness.stub.set({ failing: { 'worker start': 'WORKER_NOT_QUALIFIED' } });
    await card.getByRole('button', { name: 'Go: build this part' }).click();
    const partial = card.locator('[data-problem="partial"]');
    await partial.getByText(/Approved, but the worker did not start/u).waitFor();
    await partial.getByText('(WORKER_NOT_QUALIFIED)').waitFor();
    assert.equal(commands('task approve').length, before + 1);
    assert.equal(await page.locator('.action-notice').count(), 0, 'no success notice for half a job');
    // The project now holds the approval, as the CLI wrote it; the card offers the second step only.
    projectBecomes('approved');
    await card.getByText('It is approved, but no worker is running on it yet.').waitFor();
    const retry = card.getByRole('button', { name: 'Try starting the worker again' });
    await retry.waitFor();
    assert.equal(await card.getByRole('button', { name: 'Go: build this part' }).count(), 0);
    harness.stub.set({ failing: {} });
    await retry.click();
    await page.locator('.action-notice', { hasText: 'Started a worker for T-001.' }).waitFor();
    assert.equal(commands('task approve').length, before + 1, 'the repeat did not approve again');
    assert.equal(commands('worker start').at(-1), 'worker start --task=T-001 --worker=qwen');
    await card.locator('[data-problem="partial"]').waitFor({ state: 'detached' });
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('approves without starting, and offers the full brief and "not yet" as smaller choices', async () => {
    projectBecomes('waiting');
    const startsBefore = commands('worker start').length;
    const approvesBefore = commands('task approve').length;
    const { page, card, problems, close } = await openCard();
    assert.deepEqual(await card.locator('.card-buttons button, .card-buttons a').allInnerTexts(), ['Go: build this part', 'Read the full brief', 'Approve without starting', 'Not yet']);
    assert.match((await card.getByRole('link', { name: 'Read the full brief' }).getAttribute('href')) ?? '', /\/p\/alpha\/t\/T-001$/u);
    await card.getByRole('button', { name: 'Approve without starting' }).click();
    await page.locator('.action-notice', { hasText: 'Approved T-001 as ivo.' }).waitFor();
    assert.equal(commands('task approve').length, approvesBefore + 1);
    assert.equal(commands('worker start').length, startsBefore, 'approving starts no worker');
    // "Not yet" only stops this browser from showing the card at full size; nothing is recorded.
    await card.getByRole('button', { name: 'Not yet' }).click();
    await page.locator('#card-T-001.card-parked').waitFor();
    assert.equal(commands('task approve').length, approvesBefore + 1);
    await page.getByRole('button', { name: 'Bring back' }).click();
    await card.getByRole('button', { name: 'Go: build this part' }).waitFor();
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('lets the operator pick another configured worker before starting', async () => {
    projectBecomes('waiting');
    const { page, card, problems, close } = await openCard();
    const picker = card.getByLabel('Worker');
    await picker.waitFor();
    assert.deepEqual(await picker.locator('option').allInnerTexts(), ['qwen (qwen3-coder-30b) - default', 'glm (glm-4.6)']);
    await picker.selectOption('glm');
    await card.getByRole('button', { name: 'Go: build this part' }).click();
    await page.locator('.action-notice', { hasText: 'Approved and started the worker for T-001.' }).waitFor();
    assert.equal(commands('worker start').at(-1), 'worker start --task=T-001 --worker=glm');
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('says OK with one click: the run is applied, then accepted with the evidence', async () => {
    projectBecomes('approved');
    workerFinishes();
    mkdirSync(join(project(), 'docs', 'reviews', 'T-001'), { recursive: true });
    writeFileSync(join(project(), 'docs', 'reviews', 'T-001.md'), '# Review of T-001\n');
    touchTasks(project(), (counter += 1));
    const { page, card, problems, close } = await openCard();
    await card.getByText('It is built.', { exact: true }).waitFor();
    await card.getByText('What came out').waitFor();
    await card.getByText('What happens when you say OK').waitFor();
    const ok = card.getByRole('button', { name: 'OK: take it into the project' });
    // Review notes are optional; "change" opens the fields, and the notes file suggests project files.
    await card.getByRole('button', { name: 'change' }).click();
    const evidence = card.getByLabel('Review notes file');
    await evidence.pressSequentially('T-001.md');
    await card.getByRole('listbox', { name: 'Matching project files' }).getByRole('option').first().waitFor();
    await evidence.press('ArrowDown');
    await evidence.press('Enter');
    assert.equal(await evidence.inputValue(), 'docs/reviews/T-001.md');
    // The first try fails after the files went in: the card says exactly that.
    harness.stub.set({ failing: { 'task review': 'REVIEW_REFUSED' } });
    await ok.click();
    const partial = card.locator('[data-problem="partial"]');
    await partial.getByText(/The files are in your project, but your OK was not recorded/u).waitFor();
    await partial.getByText('(REVIEW_REFUSED)').waitFor();
    const applies = commands('task apply').length;
    assert.equal(applies, 1);
    // The retry records the OK only: applying again would be a no-op the CLI may refuse.
    projectBecomes('applied');
    harness.stub.set({ failing: {} });
    await card.getByRole('button', { name: 'Try recording my OK again' }).click();
    await page.locator('.action-notice', { hasText: 'Took the result into the project and recorded your OK for T-001.' }).waitFor();
    assert.equal(commands('task apply').length, applies, 'the repeat did not apply again');
    assert.equal(commands('task apply')[0], `task apply --id=T-001 --run=${RUN} --by=ivo`);
    assert.equal(commands('task review').at(-1), 'task review --id=T-001 --verdict=accepted --evidence=docs/reviews/T-001.md --by=ivo');
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('sends a part back with a remark: the remark becomes an ordinary file, then the worker starts on top of the run', async () => {
    projectBecomes('applied');
    workerFinishes();
    touchTasks(project(), (counter += 1));
    const { page, card, problems, close } = await openCard();
    await card.getByRole('button', { name: 'Send it back with a remark…' }).click();
    const form = page.getByRole('form', { name: 'Send it back with a remark' });
    await form.getByRole('button', { name: 'Send it back and start the worker' }).click();
    await form.getByText('Your remark for the worker is required.').waitFor();
    await form.getByLabel('Your remark for the worker').fill('Please keep the old error codes.');
    // Typing survives a redraw of the page (a change of the project).
    touchTasks(project(), (counter += 1));
    await page.waitForTimeout(400);
    assert.equal(await form.getByLabel('Your remark for the worker').inputValue(), 'Please keep the old error codes.');
    await form.getByRole('button', { name: 'Send it back and start the worker' }).click();
    await page.locator('.action-notice', { hasText: 'Sent back to the worker:' }).waitFor();
    const folder = join(project(), 'docs', 'reviews', 'T-001');
    const files = readdirSync(folder).filter((name) => name.startsWith('operator-'));
    assert.equal(files.length, 1, 'one ordinary file under docs/reviews');
    assert.match(readFileSync(join(folder, files[0] ?? ''), 'utf8'), /Please keep the old error codes\./u);
    assert.equal(existsSync(join(project(), '.tinysdd', 'docs')), false, 'nothing is written under .tinysdd by the daemon');
    assert.equal(commands('task review').at(-1), `task review --id=T-001 --verdict=revision --evidence=docs/reviews/T-001/${files[0] ?? ''} --by=ivo`);
    assert.equal(commands('worker start').at(-1), `worker start --task=T-001 --worker=qwen --base-run=${RUN}`);
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('tells what gets built and when it is done from the operator section of the brief, and falls back to the outcome of an older brief', async () => {
    projectBecomes('waiting');
    const brief = join(project(), 'briefs', 'T-001.md');
    const original = readFileSync(brief, 'utf8');
    writeFileSync(brief, `# Task T-001: validate reservations\n\n## For the operator\n\nWhat gets built:\n\n- A reservation whose end is before its start is refused.\n- Nothing else about reservations changes.\n\nDone when:\n\n- The new tests pass.\n- The public API is unchanged.\n\n## Outcome and boundaries\n\nTechnical outcome the operator does not need.\n`);
    touchTasks(project(), (counter += 1));
    const { card, problems, close } = await openCard();
    const built = card.locator('section.card-section', { hasText: 'What gets built' });
    await built.getByText('A reservation whose end is before its start is refused.').waitFor();
    await card.locator('section.card-section', { hasText: 'Done when' }).getByText('The public API is unchanged.').waitFor();
    assert.equal(await card.getByText('Technical outcome the operator does not need.').count(), 0, 'the operator section is what is shown');
    // An older brief has no such section: the first paragraph of its outcome stands in, and says so. Nothing is edited.
    writeFileSync(brief, `# Task T-001: validate reservations\n\n## Outcome and boundaries\n\nReservations with a bad date range are refused.\n\nA second paragraph that stays out of the card.\n`);
    touchTasks(project(), (counter += 1));
    await card.getByText('Reservations with a bad date range are refused.').waitFor();
    assert.equal(await card.getByText('A second paragraph that stays out of the card.').count(), 0);
    await card.getByText('The first paragraph of the brief.').waitFor();
    assert.equal(await card.getByText('Done when').count(), 0, 'no "Done when" is invented');
    assert.match((await card.getByRole('link', { name: 'Read the full brief' }).getAttribute('href')) ?? '', /\/t\/T-001$/u);
    assert.equal(readFileSync(brief, 'utf8').includes('## For the operator'), false, 'the daemon edits no brief');
    writeFileSync(brief, original);
    touchTasks(project(), (counter += 1));
    assert.deepEqual(noise(problems), []);
    await close();
  });

  it('accepts the feature once every part is accepted, in the same words', async () => {
    projectBecomes('accepted');
    const { page, close, problems } = await openCard();
    const feature = page.locator('#card-feature-feat-one');
    await feature.getByRole('heading', { name: 'Feature feat-one is ready to accept' }).waitFor();
    await feature.getByText('What happens when you accept').waitFor();
    await feature.getByRole('button', { name: 'Accept the feature' }).click();
    await page.locator('.action-notice', { hasText: 'Accepted the feature as ivo.' }).waitFor();
    assert.match(commands('feature accept').at(-1) ?? '', /^feature accept --feature=feat-one --by=ivo --reason=/u);
    projectBecomes('accepted', 'handmade-usage-report-accepted.json');
    await page.locator('.view-inbox .turn').getByText('Nothing waits for you.').waitFor();
    await page.getByRole('button', { name: 'Dismiss' }).click();
    assert.equal(await page.locator('.action-notice').count(), 0);
    assert.deepEqual(noise(problems), []);
    await close();
  });
});
