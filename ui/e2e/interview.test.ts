// The interview in a real Chromium: one sentence to a brief that waits for the operator, a reload in the middle, a changed answer, the
// maximum, an unparseable reply, a failed turn, the brief that exists already, the refusals, and the three fixes of the document view.
// The daemon runs the real `tinysdd` CLI of this checkout; the model is the scripted fake Pi. Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { eventually } from '../dist/api/harness.js';
import { asks, clean, finishes, type Step } from '../dist/features/engine-rig.js';
import { assertQuiet, DESKTOP, PHONE, SHOTS, startFeatureRig, type FeatureRig, type RigOptions } from './feature-rig.ts';

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const ID = 'broker-recut';
const SENTENCE = 'Notify me on Telegram when a pull request gets a review';
const LONG_WAIT = 60_000;

const visibleView = (page: Page): ReturnType<Page['locator']> => page.locator('.view-features:not([hidden])');
const visibleFeature = (page: Page): ReturnType<Page['locator']> => page.locator('.view-feature:not([hidden])');
const visibleDocument = (page: Page): ReturnType<Page['locator']> => page.locator('.view-document:not([hidden])');
const interviewCard = (page: Page): ReturnType<Page['locator']> => page.locator('.view-idea:not([hidden]) section.interview');
const boardCard = (page: Page): ReturnType<Page['locator']> => visibleView(page).locator(`a.fc[data-feature="${ID}"]`);

/** The card of the interview in the first lane of the board opens the page of the idea, where the question is answered. */
async function openIdea(page: Page): Promise<void> {
  await visibleView(page).locator('a.fc-interview').click();
  await page.locator('.view-idea:not([hidden])').waitFor();
}

/** An idea that became a feature has no page of its own any more: the way back is the board. */
async function backToBoard(page: Page): Promise<void> {
  await page.locator('.view-idea:not([hidden])').getByRole('link', { name: 'Back to the features' }).click();
  await visibleView(page).waitFor();
}

function turn(n: number, ...texts: string[]): Step {
  return { when: [`Interview turn: question ${String(n)} of`], answers: texts.map((text) => ({ text })) };
}

/** The writer of the brief and a clean reviewer: what runs after the interview. */
function documentSteps(rig: FeatureRig): Step[] {
  const copy = [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: `changes/${ID}/proposal.md` }];
  return [
    { when: ['Write the brief of change'], answers: [{ copy, text: 'Wrote it.' }] },
    { when: ['Review the brief of change'], answers: [{ text: clean() }] },
  ];
}

async function startInterview(page: Page, sentence = SENTENCE): Promise<void> {
  const view = visibleView(page);
  await view.getByLabel('Your idea in one sentence').fill(sentence);
  await view.getByRole('button', { name: 'Start a feature' }).click();
}

describe('the interview in a browser', () => {
  const rigs: FeatureRig[] = [];
  let browser: Browser | undefined;

  const chromiumOnce = async (): Promise<Browser> => {
    browser ??= await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
    return browser;
  };

  const newRig = async (options: RigOptions = {}): Promise<FeatureRig> => {
    const rig = await startFeatureRig(options);
    rigs.push(rig);
    return rig;
  };

  after(async () => {
    await browser?.close();
    for (const rig of rigs) {
      await rig.harness.close();
    }
  });

  it('takes one sentence to a brief that waits for the operator, and keeps the interview readable on the brief', async () => {
    const rig = await newRig();
    rig.setScript([
      turn(1, asks('Who will use it?', ['Only me', 'My whole team'], 3)),
      turn(2, asks('What should the message say?', ['The title only', 'The title and the link'])),
      turn(3, finishes({ open: ['What if Telegram is down?'] })),
      ...documentSteps(rig),
    ]);
    const { page, problems } = await rig.open(await chromiumOnce());
    const view = visibleView(page);
    await view.getByText('No feature yet').waitFor();
    await startInterview(page);
    await openIdea(page);
    const card = interviewCard(page);
    await card.getByRole('button', { name: 'Only me' }).waitFor();
    await card.locator('.interview-progress', { hasText: 'question 1 of about 3' }).waitFor();
    await card.getByRole('button', { name: 'You decide and write it down' }).waitFor();
    await card.getByRole('button', { name: 'Enough, write what it does' }).waitFor();
    await page.screenshot({ path: join(SHOTS, 'interview-question-dark-desktop.png'), fullPage: true });
    await card.getByRole('button', { name: 'Only me' }).click();
    await card.getByText('What should the message say?').waitFor();
    assert.equal(await card.locator('.interview-answers li').count(), 1, 'the answer so far stays above the question');
    await card.getByRole('button', { name: 'You decide and write it down' }).click();
    // The interview ends, the feature is made and the writer and the reviewer work on the brief; it ends at the operator.
    await interviewCard(page).waitFor({ state: 'detached' });
    await backToBoard(page);
    const feature = boardCard(page);
    await feature.locator('.fc-marker').waitFor({ timeout: LONG_WAIT });
    await feature.click();
    const doc = visibleDocument(page);
    await doc.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor();
    // The brief is not approved by itself.
    await doc.getByRole('button', { name: 'Approve: this is what I want' }).waitFor();
    assert.equal(await doc.locator('.doc-states .pill', { hasText: 'approved' }).count(), 0);
    // Step 1 of the feature keeps the interview readable: the idea, the questions with their answers.
    await visibleFeature(page).locator('.fstep[data-step="idea"]').click();
    const record = visibleFeature(page).locator('.step-idea');
    await record.getByText('Only me').waitFor();
    await record.locator('.interview-delegated').waitFor();
    await record.getByText(SENTENCE).waitFor();
    await page.screenshot({ path: join(SHOTS, 'interview-record-dark-desktop.png'), fullPage: true });
    assertQuiet(problems);
    const writer = readFileSync(`${rig.project}/changes/${ID}/proposal.md`, 'utf8');
    assert.ok(writer.length > 0);
  });

  it('survives a reload in the middle, keeps what was typed across redraws, and changes an earlier answer', async () => {
    const rig = await newRig();
    rig.setScript([
      turn(1, asks('Who will use it?', ['Only me', 'My whole team'])),
      turn(2, asks('Which channel?', ['Telegram', 'Email']), asks('How big is the team?', ['Two', 'Ten'])),
      turn(3, asks('How often?', ['Always', 'Daily'])),
    ]);
    const { page, problems } = await rig.open(await chromiumOnce());
    await startInterview(page);
    await openIdea(page);
    let card = interviewCard(page);
    await card.getByRole('button', { name: 'Only me' }).click();
    await card.getByText('Which channel?').waitFor();
    await card.getByLabel('Or type your own answer').fill('half a thought');
    // Opening the change of an earlier answer redraws the card; the text typed for the question that waits must come back.
    await card.getByRole('button', { name: 'Change the answer to question 1' }).click();
    await card.locator('.interview-change').waitFor();
    assert.equal(await card.locator('input[data-key$=":text:2"]').inputValue(), 'half a thought');
    await card.getByRole('button', { name: 'Keep the answer to question 1' }).click();
    await card.locator('.interview-change').waitFor({ state: 'detached' });
    assert.equal(await card.locator('input[data-key$=":text:2"]').inputValue(), 'half a thought');
    await page.reload();
    await page.locator('.main-shell').waitFor();
    card = interviewCard(page);
    await card.getByText('Which channel?').waitFor();
    assert.equal(await card.locator('.interview-answers li').count(), 1, 'the answer given before the reload is still there');
    await card.getByRole('button', { name: 'Telegram' }).click();
    await card.getByText('How often?').waitFor();
    // Change the first answer: the later questions are dropped and the interview continues from there.
    await card.getByRole('button', { name: 'Change the answer to question 1' }).click();
    await card.locator('.interview-change').getByRole('button', { name: 'My whole team' }).click();
    await card.getByText('How big is the team?').waitFor();
    assert.equal(await card.getByText('How often?').count(), 0);
    assert.equal(await card.locator('.interview-answers li').count(), 1);
    await card.locator('.interview-answers li', { hasText: 'My whole team' }).waitFor();
    assertQuiet(problems);
  });

  it('shows an unparseable reply as a plain question with only the text field, and ends by itself at the maximum', async () => {
    const rig = await newRig({ maxQuestions: 2 });
    rig.setScript([turn(1, 'What matters most here? I forgot the block.'), turn(2, asks('Which channel?', ['Telegram', 'Email'])), ...documentSteps(rig)]);
    const { page, problems } = await rig.open(await chromiumOnce());
    await startInterview(page);
    await openIdea(page);
    const card = interviewCard(page);
    await card.getByText('What matters most here? I forgot the block.').waitFor();
    assert.equal(await card.locator('.interview-options .button').count(), 1, 'only "You decide and write it down" besides the text field');
    await card.getByLabel('Your answer').fill('Speed.');
    await card.getByRole('button', { name: 'Answer' }).click();
    await card.getByRole('button', { name: 'Telegram' }).click();
    await card.getByText('reached its limit of 2 questions and ended by itself').waitFor();
    await interviewCard(page).waitFor({ state: 'detached', timeout: LONG_WAIT });
    await backToBoard(page);
    await visibleView(page).locator('a.fc-feature .fc-marker').first().waitFor({ timeout: LONG_WAIT });
    assertQuiet(problems);
  });

  it('shows a failed turn with its error and asks again on "Try again"; the operator can write the brief from what there is', async () => {
    const rig = await newRig({ runTimeoutMs: 3000 });
    rig.setScript([{ when: ['Interview turn: question 1 of'], answers: [{ hang: true }, { text: asks('Who will use it?') }] }]);
    const { page, problems } = await rig.open(await chromiumOnce());
    await startInterview(page);
    await openIdea(page);
    const card = interviewCard(page);
    await card.locator('.file-error', { hasText: 'did not finish' }).waitFor({ timeout: LONG_WAIT });
    await card.getByRole('button', { name: 'Enough, write what it does' }).waitFor();
    await page.screenshot({ path: join(SHOTS, 'interview-failed-dark-desktop.png'), fullPage: true });
    await card.getByRole('button', { name: 'Try again' }).click();
    await card.getByText('Who will use it?').waitFor({ timeout: LONG_WAIT });
    await card.getByRole('button', { name: 'Discard' }).click();
    await interviewCard(page).waitFor({ state: 'detached' });
    await backToBoard(page);
    await visibleView(page).getByText('No feature yet').waitFor();
    assertQuiet(problems.filter((line) => !line.includes('status of 4')));
  });

  it('makes a feature from a brief that exists in the project, as a draft the operator can send to review', async () => {
    const rig = await newRig();
    rig.setScript([{ when: ['Review the brief of change'], answers: [{ text: clean() }] }]);
    writeFileSync(join(rig.project, 'my-brief.md'), readFileSync(join(rig.fixture, 'changes', ID, 'proposal.md'), 'utf8'));
    const { page, problems } = await rig.open(await chromiumOnce());
    const view = visibleView(page);
    await view.getByRole('button', { name: 'I have it written down already…' }).click();
    await view.getByLabel('Title of the feature').fill('Broker recut');
    const file = view.getByLabel('Path of the file in the project');
    await file.fill('my-br');
    await view.getByRole('option', { name: 'my-brief.md' }).click();
    assert.equal(await file.inputValue(), 'my-brief.md');
    await page.screenshot({ path: join(SHOTS, 'new-idea-brief-dark-desktop.png'), fullPage: true });
    await view.getByRole('button', { name: 'Create feature' }).click();
    await boardCard(page).click();
    const doc = visibleDocument(page);
    await doc.getByRole('button', { name: 'Have it checked as it is' }).waitFor();
    assert.equal(readFileSync(join(rig.project, 'changes', ID, 'proposal.md'), 'utf8'), readFileSync(join(rig.project, 'my-brief.md'), 'utf8'));
    await doc.getByRole('button', { name: 'Approve: this is what I want' }).waitFor();
    await doc.getByRole('button', { name: 'Have it checked as it is' }).click();
    await doc.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor({ timeout: LONG_WAIT });
    assertQuiet(problems);
  });

  it('refuses before the operator types: the controller is not configured, and an older CLI hides the whole card', async () => {
    const rig = await newRig({ noController: true });
    const { page, problems } = await rig.open(await chromiumOnce());
    const view = visibleView(page);
    await view.locator('.idea-refusal .feature-problem', { hasText: 'CONTROLLER_NOT_CONFIGURED' }).waitFor();
    assert.equal(await view.getByRole('button', { name: 'Start a feature' }).isDisabled(), true);
    await view.getByRole('button', { name: 'I have it written down already…' }).waitFor();
    assertQuiet(problems);
    const old = await newRig({ oldCli: true });
    const second = await old.open(await chromiumOnce());
    await visibleView(second.page).locator('.feature-unsupported').waitFor();
    assert.equal(await visibleView(second.page).getByLabel('Your idea in one sentence').isVisible(), false);
  });

  it('shows a feature page with a breadcrumb of project, features, feature and step, one row of buttons, and a status sentence of its own', async () => {
    const rig = await newRig();
    rig.setScript(documentSteps(rig));
    rig.createChange(ID, 'Broker recut');
    const { page, problems } = await rig.open(await chromiumOnce());
    await boardCard(page).click();
    const head = visibleFeature(page).locator('.feature-head');
    const status = head.locator('.feature-status');
    assert.ok((await status.innerText()).length > 0, 'the page has a status sentence');
    assert.ok(!(await status.evaluate((node) => getComputedStyle(node).fontFamily)).toLowerCase().includes('mono'), 'the status sentence is in the normal face');
    const doc = visibleDocument(page);
    await doc.getByLabel('A note about what it does').fill('A broker between two systems.');
    await doc.getByRole('button', { name: 'Write what it does' }).click();
    await doc.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor({ timeout: LONG_WAIT });
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem');
    assert.deepEqual(await crumbs.allInnerTexts(), ['alpha', 'Features', 'Broker recut', 'What it does']);
    assert.equal(await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Features' }).getAttribute('href'), '/p/alpha');
    // A box is read at once, and the page redraws the buttons when a read arrives; ask again until both are on the page at the same time.
    const boxes = async (): Promise<readonly [Box, Box] | null> => {
      const first = await doc.getByRole('button', { name: 'Approve: this is what I want' }).boundingBox();
      const second = await doc.getByRole('button', { name: 'Have it checked once more' }).boundingBox();
      return first !== null && second !== null ? [first, second] : null;
    };
    const found: (readonly [Box, Box])[] = [];
    await eventually(async () => {
      const pair = await boxes();
      if (pair !== null) {
        found.push(pair);
      }
      return pair !== null;
    }, LONG_WAIT);
    const [approve, round] = found[0] ?? [];
    assert.ok(approve !== undefined && round !== undefined);
    assert.ok(Math.abs(approve.y - round.y) <= 1 && Math.abs(approve.height - round.height) <= 1, `the buttons share a row: ${JSON.stringify([approve, round])}`);
    await page.screenshot({ path: join(SHOTS, 'document-actions-dark-desktop.png'), fullPage: true });
    assertQuiet(problems);
  });

  it('draws the new idea and the interview in both themes at desktop and phone width without horizontal scroll', async () => {
    const rig = await newRig();
    rig.setScript([turn(1, asks('What should happen when a title contains a comma or a line break, and what should the file look like afterwards?', ['Quote it, as in RFC 4180', 'Replace it by a space', 'Drop the whole row'], 6))]);
    const first = await rig.open(await chromiumOnce());
    await startInterview(first.page, 'Export the list of open pull requests as CSV so I can pipe it into other tools on the command line');
    await openIdea(first.page);
    await interviewCard(first.page).getByRole('button', { name: 'Quote it, as in RFC 4180' }).click();
    await interviewCard(first.page).getByRole('button', { name: 'Replace it by a space' }).waitFor({ state: 'detached' }).catch(() => undefined);
    await first.context.close();
    for (const scheme of ['dark', 'light'] as const) {
      for (const [name, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        const { page, context, problems } = await rig.open(await chromiumOnce(), { size, scheme });
        await visibleView(page).locator('a.fc-interview').waitFor();
        await page.screenshot({ path: join(SHOTS, `board-interview-${scheme}-${name}.png`), fullPage: true });
        await openIdea(page);
        await interviewCard(page).waitFor();
        await page.screenshot({ path: join(SHOTS, `interview-${scheme}-${name}.png`), fullPage: true });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `the idea page scrolls sideways by ${String(overflow)}px at ${name} in ${scheme}`);
        await page.goBack();
        await visibleView(page).getByRole('button', { name: 'I have it written down already…' }).click();
        await page.screenshot({ path: join(SHOTS, `new-idea-${scheme}-${name}.png`), fullPage: true });
        assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
        assert.deepEqual(problems.filter((line) => !line.includes('status of 4')), []);
        await context.close();
      }
    }
  });
});
