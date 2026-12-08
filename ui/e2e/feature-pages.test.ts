// The features as the pages of a project (#267) in a real Chromium: the board with its lanes and its card for what has no feature, the page of one
// feature with its step bar, the Inbox grouped per feature with the three kinds of card, and the old addresses. The daemon runs the real `tinysdd`
// CLI for the documents and the stand-in CLI for the parts; the model is the scripted fake Pi. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { asks, clean, type Step } from '../dist/features/engine-rig.js';
import { makeTempDir } from '../dist/testing.js';
import { assertQuiet, DESKTOP, PHONE, SHOTS, startFeatureRig, type FeatureRig } from './feature-rig.ts';

const ID = 'broker-recut';
const LONG_WAIT = 60_000;

/** One part of the feature that has a brief, and one part that belongs to no feature; both wait for the operator's go. */
function partsFixture(): string {
  const task = (id: string, feature: string | null, order: number): Record<string, unknown> => ({
    id,
    feature,
    brief: `briefs/${id}.md`,
    checks: `briefs/${id}.checks.json`,
    dependsOn: [],
    allow: ['src/a.ts'],
    protect: [],
    status: 'pending_approval',
    blockedBy: [],
    order,
    dependents: [],
  });
  const file = join(makeTempDir(), 'next.json');
  writeFileSync(file, JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks: [task('B-001', ID, 1), task('L-001', null, 2)], next: null } }));
  return file;
}

/** The briefs of the two parts, each with the title line a brief has, so the cards say what the part is; the page is told they changed. */
function writeBriefs(project: string): void {
  mkdirSync(join(project, 'briefs'), { recursive: true });
  writeFileSync(join(project, 'briefs', 'B-001.md'), '# Task B-001: Read the broker list\n\nThe broker list is read from the file the operator names.\n');
  writeFileSync(join(project, 'briefs', 'L-001.md'), '# Task L-001: Print the usage text\n\nThe command prints its usage text when it gets no arguments.\n');
  // The titles are read when the parts are; a new empty ledger file in the runs folder makes the daemon read the parts again.
  writeFileSync(join(project, '.tinysdd', 'runs', 'ui-refresh.jsonl'), '');
}

const visibleBoard = (page: Page): ReturnType<Page['locator']> => page.locator('.view-features:not([hidden])');
const visibleFeature = (page: Page): ReturnType<Page['locator']> => page.locator('.view-feature:not([hidden])');
const visibleDocument = (page: Page): ReturnType<Page['locator']> => page.locator('.view-document:not([hidden])');
const visibleInbox = (page: Page): ReturnType<Page['locator']> => page.locator('.view-inbox:not([hidden])');
const lane = (page: Page, name: string): ReturnType<Page['locator']> => visibleBoard(page).locator(`.lane[data-lane="${name}"]`);

function steps(rig: FeatureRig): Step[] {
  const copy = [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: `changes/${ID}/proposal.md` }];
  return [
    { when: ['Interview turn: question 1 of'], answers: [{ text: asks('Who will use it?', ['Only me', 'My whole team']) }] },
    { when: ['Write the brief of change'], answers: [{ copy, text: 'Wrote it.' }] },
    { when: ['Review the brief of change'], answers: [{ text: clean() }] },
  ];
}

describe('the features as pages in a browser', () => {
  const rigs: FeatureRig[] = [];
  let browser: Browser | undefined;

  const chromiumOnce = async (): Promise<Browser> => {
    browser ??= await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
    return browser;
  };

  const newRig = async (): Promise<FeatureRig> => {
    const rig = await startFeatureRig({ next: partsFixture() });
    writeBriefs(rig.project);
    rigs.push(rig);
    rig.setScript(steps(rig));
    rig.createChange(ID, 'Broker recut');
    return rig;
  };

  after(async () => {
    await browser?.close();
    for (const rig of rigs) {
      await rig.harness.close();
    }
  });

  it('opens the project on the board: PRODUCT with four lanes, BUILD with two, a card per feature, per interview and for what has no feature', async () => {
    const rig = await newRig();
    const { page, problems } = await rig.open(await chromiumOnce(), { path: '/p/alpha' });
    const board = visibleBoard(page);
    await board.getByRole('heading', { level: 1, name: 'Features' }).waitFor();
    await board.getByRole('heading', { name: 'What do you want next?' }).waitFor();
    await board.getByRole('button', { name: 'I have it written down already…' }).waitFor();
    const card = lane(page, 'brief').locator(`a.fc[data-feature="${ID}"]`);
    await card.locator('.fc-marker').waitFor();
    assert.deepEqual(await board.locator('.block-name').allInnerTexts(), ['PRODUCT', 'BUILD']);
    assert.deepEqual((await board.locator('.lane-cap').allInnerTexts()).map((text) => text.toLowerCase()), ['1 · the idea', '2 · what it does', '3 · how it is built', '4 · the parts', '5 · building', '6 · done']);
    await lane(page, 'build').locator('a.fc-loose', { hasText: 'Without a feature' }).waitFor();
    await board.getByLabel('Your idea in one sentence').fill('Notify me when a pull request gets a review');
    await board.getByRole('button', { name: 'Start a feature' }).click();
    await lane(page, 'idea').locator('a.fc-interview').waitFor({ timeout: LONG_WAIT });
    assert.equal(await board.locator('.block-product .lane').count(), 4);
    assert.equal(await board.locator('.block-build .lane').count(), 2);
    assertQuiet(problems);
  });

  it('shows one feature as a page that opens on its current step, with reached steps as links and the others closed', async () => {
    const rig = await newRig();
    const { page, problems } = await rig.open(await chromiumOnce(), { path: `/p/alpha/features/${ID}` });
    const bar = visibleFeature(page).getByRole('navigation', { name: 'Steps of this feature' });
    await bar.waitFor();
    assert.equal(await visibleFeature(page).getByRole('heading', { level: 1 }).innerText(), 'Broker recut');
    assert.equal(await visibleFeature(page).locator('.phase-badge').innerText(), 'PRODUCT');
    await visibleFeature(page).locator('.fstep[data-step="brief"].fstep-shown').waitFor();
    assert.equal(await bar.locator('a.fstep').count(), 2, 'the idea and the brief are reached');
    for (const step of ['design', 'slices', 'build', 'accepted']) {
      assert.equal(await bar.locator(`div.fstep[data-step="${step}"]`).getAttribute('aria-disabled'), 'true', `${step} cannot be opened`);
    }
    assert.equal(await visibleFeature(page).getByRole('tab').count(), 0, 'there are no tabs: the step bar is the navigation');
    // The address of a step that is not reached becomes the current step.
    await page.goto(new URL(`/p/alpha/features/${ID}/slices`, page.url()).href);
    await visibleFeature(page).locator('.fstep[data-step="brief"].fstep-shown').waitFor();
    assert.equal(new URL(page.url()).pathname, `/p/alpha/features/${ID}`);
    // Step 1 explains why there is no interview.
    await bar.locator('a.fstep[data-step="idea"]').click();
    await visibleFeature(page).locator('.step-idea', { hasText: 'did not start from an interview' }).waitFor();
    await visibleDocument(page).waitFor({ state: 'hidden' });
    // The part of this feature is on the step of the building, once the feature has got there: the page of what has no feature shows its own.
    await page.goto(new URL('/p/alpha/without-feature', page.url()).href);
    await page.locator('.view-loose:not([hidden])').getByRole('heading', { level: 1, name: 'Without a feature' }).waitFor();
    await page.locator('.view-loose:not([hidden]) #card-L-001').waitFor();
    assertQuiet(problems);
  });

  it('groups the Inbox per feature: a document to read, a part to go, an interview question, and the parts without a feature', async () => {
    const rig = await newRig();
    const { page, problems } = await rig.open(await chromiumOnce(), { path: '/p/alpha' });
    const board = visibleBoard(page);
    await board.getByLabel('Your idea in one sentence').fill('Notify me when a pull request gets a review');
    await board.getByRole('button', { name: 'Start a feature' }).click();
    await lane(page, 'idea').locator('a.fc-interview').waitFor({ timeout: LONG_WAIT });
    await lane(page, 'brief').locator(`a.fc[data-feature="${ID}"]`).click();
    const doc = visibleDocument(page);
    await doc.getByLabel('A note about what it does').fill('A broker between two systems.');
    await doc.getByRole('button', { name: 'Write what it does' }).click();
    await doc.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor({ timeout: LONG_WAIT });
    await page.goto(new URL('/p/alpha/inbox', page.url()).href);
    const inbox = visibleInbox(page);
    const feature = inbox.locator(`.inbox-group[data-group="feature:${ID}"]`);
    await feature.waitFor();
    assert.equal(await feature.locator('.inbox-group-title').innerText(), 'Broker recut');
    assert.equal(await feature.locator('.phase-badge').innerText(), 'PRODUCT');
    assert.equal(await feature.locator('a.inbox-group-link').getAttribute('href'), `/p/alpha/features/${ID}`);
    await feature.getByRole('link', { name: 'Read it and decide' }).waitFor();
    await feature.locator('#card-B-001').getByRole('button', { name: /^Go: build this part/u }).waitFor();
    const idea = inbox.locator('.inbox-group[data-group^="interview:"]');
    await idea.getByRole('link', { name: 'Answer the question' }).waitFor();
    assert.equal(await idea.locator('.phase-badge').innerText(), 'PRODUCT');
    const loose = inbox.locator('.inbox-group[data-group="loose"]');
    assert.equal(await loose.locator('.inbox-group-title').innerText(), 'Without a feature');
    assert.equal(await loose.locator('.phase-badge').innerText(), 'BUILD');
    await loose.locator('#card-L-001').waitFor();
    assert.deepEqual(await inbox.locator('.inbox-group .phase-badge').allInnerTexts(), ['PRODUCT', 'PRODUCT', 'BUILD'], 'the product groups come before the build groups');
    await idea.getByRole('link', { name: 'Answer the question' }).click();
    await page.locator('.view-idea:not([hidden]) section.interview').getByRole('button', { name: 'Only me' }).waitFor();
    assertQuiet(problems);
  });

  it('keeps the addresses of before working: a document, a task, the old lists of conversations and changes, and the old default of a project', async () => {
    const rig = await newRig();
    const { page, problems } = await rig.open(await chromiumOnce(), { path: `/p/alpha/features/${ID}/brief` });
    await visibleFeature(page).locator('.fstep[data-step="brief"].fstep-shown').waitFor();
    await visibleDocument(page).waitFor();
    const origin = new URL(page.url()).origin;
    await page.goto(`${origin}/p/alpha/features`);
    await visibleBoard(page).getByRole('heading', { level: 1, name: 'Features' }).waitFor();
    await page.goto(`${origin}/p/alpha/t/B-001`);
    await page.locator('aside.task-dialog').waitFor();
    await page.goto(`${origin}/p/alpha/conversations`);
    await page.locator('.view:not([hidden]) h1.view-title').waitFor();
    await page.goto(`${origin}/p/alpha/changes`);
    await page.locator('.view:not([hidden]) h1.view-title').waitFor();
    await page.goto(`${origin}/p/alpha/tasks`);
    await page.getByRole('heading', { level: 1, name: 'Work log' }).waitFor();
    assertQuiet(problems.filter((line) => !line.includes('status of 404')));
  });

  it('shows an error of the CLI as one plain sentence with its code, and the raw text only behind technical details', async () => {
    const rig = await newRig();
    const { page } = await rig.open(await chromiumOnce(), { path: '/p/alpha' });
    await visibleBoard(page).locator(`a.fc[data-feature="${ID}"]`).waitFor();
    const dump = "tinysdd did not print a JSON envelope (exit 1). stderr: undefined at resolve (node:path:1257:7) at replay (file:///tmp/stub/tinysdd.mjs:33:28) { code: 'ERR_INVALID_ARG_TYPE' }";
    await page.route('**/api/projects/alpha/features', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'TINYSDD_INVALID_OUTPUT', message: dump } }) }));
    for (const path of ['/p/alpha/features', `/p/alpha/features/${ID}`]) {
      await page.goto(new URL(path, page.url()).href);
      const problem = page.locator('.view:not([hidden]) .problem');
      await problem.waitFor();
      const shown = await problem.locator('p.file-error').innerText();
      assert.match(shown, /Something went wrong/u);
      assert.match(shown, /TINYSDD_INVALID_OUTPUT/u);
      assert.doesNotMatch(shown, /stderr|node:path|\.mjs|envelope/u);
      const details = problem.locator('details.problem-details');
      assert.equal(await details.getAttribute('open'), null);
      await details.locator('summary').click();
      assert.match(await details.locator('.problem-raw').innerText(), /stderr: undefined at resolve/u);
    }
  });

  it('draws the board, a feature page and the Inbox in both themes at desktop and phone width without horizontal scroll', async () => {
    const rig = await newRig();
    for (const scheme of ['dark', 'light'] as const) {
      for (const [name, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        const { page, context, problems } = await rig.open(await chromiumOnce(), { size, scheme, path: '/p/alpha' });
        await visibleBoard(page).locator(`a.fc[data-feature="${ID}"]`).waitFor();
        for (const [label, path, ready] of [['board', '/p/alpha', 'a.fc-loose'], ['feature', `/p/alpha/features/${ID}`, '.doc-start'], ['inbox', '/p/alpha/inbox', '.inbox-group']] as const) {
          await page.goto(new URL(path, page.url()).href);
          await page.locator(`.view:not([hidden]) ${ready}`).first().waitFor();
          await page.screenshot({ path: join(SHOTS, `feature-pages-${label}-${scheme}-${name}.png`), fullPage: true });
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(overflow <= 0, `${label} scrolls sideways by ${String(overflow)}px at ${name} in ${scheme}`);
        }
        assert.deepEqual(problems.filter((line) => !line.includes('status of 4')), []);
        await context.close();
      }
    }
  });
});
