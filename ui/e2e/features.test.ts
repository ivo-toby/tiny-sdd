// The product stage in a real Chromium: the Features board and the page of one feature, with its document at steps 2 to 4, against the real `tinysdd` CLI of this checkout
// and the scripted fake Pi (no model): a feature from its title to registered tasks, a comment on a selection with a proposal
// taken, a finding below the threshold sent to the writer, a document that changed under the reader, an older CLI, and the inbox.
// Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { eventually } from '../dist/api/harness.js';
import { clean, finding, findings, happyPath, type Step } from '../dist/features/engine-rig.js';
import { assertQuiet, DESKTOP, PHONE, SHOTS, startFeatureRig, type FeatureRig } from './feature-rig.ts';

const ID = 'broker-recut';
const FENCE = '```';
const BRIEF_FILE = `changes/${ID}/proposal.md`;
const PHRASE = 'sequential lifecycle';

function proposal(block: Record<string, unknown>): string {
  return `My answer.\n\n${FENCE}json\n${JSON.stringify({ tinysddProposal: 1, ...block })}\n${FENCE}\n`;
}

/** A writer that copies the example brief, a reviewer with the given answers, and a writer that answers comments. */
function briefSteps(rig: FeatureRig, reviews: readonly string[], extra: readonly Step[] = []): Step[] {
  const copy = [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: BRIEF_FILE }];
  return [
    { when: ['Write the brief of change'], answers: [{ copy, text: 'Wrote it.' }] },
    { when: ['Revise the brief of change'], answers: [{ copy, text: 'Revised it.' }] },
    { when: ['Review the brief of change'], answers: reviews.map((text) => ({ text })) },
    ...extra,
  ];
}

const visibleView = (page: Page): ReturnType<Page['locator']> => page.locator('.view-features:not([hidden])');
const visibleFeature = (page: Page): ReturnType<Page['locator']> => page.locator('.view-feature:not([hidden])');
const visibleDocument = (page: Page): ReturnType<Page['locator']> => page.locator('.view-document:not([hidden])');
const boardCard = (page: Page): ReturnType<Page['locator']> => visibleView(page).locator(`a.fc[data-feature="${ID}"]`);
const stepOf = (page: Page, name: string, also = ''): ReturnType<Page['locator']> => visibleFeature(page).locator(`.fstep[data-step="${name}"]${also}`);

/** What each text is about, as the buttons of its step say. */
const WHAT: Readonly<Record<string, string | undefined>> = { brief: 'what it does', design: 'how it is built', slices: 'the parts' };

/** Asks the writer to write the document on screen. */
async function writeDocument(page: Page, doc: string, idea: string): Promise<void> {
  const view = visibleDocument(page);
  const what = WHAT[doc] ?? doc;
  await view.getByLabel(`A note about ${what}`).fill(idea);
  await view.getByRole('button', { name: `Write ${what}` }).click();
  await view.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor({ timeout: 60_000 });
}

describe('the product stage in a browser', () => {
  const rigs: FeatureRig[] = [];
  let browser: Browser | undefined;

  const chromiumOnce = async (): Promise<Browser> => {
    browser ??= await chromium.launch();
    mkdirSync(SHOTS, { recursive: true });
    return browser;
  };

  const newRig = async (options: Parameters<typeof startFeatureRig>[0] = {}): Promise<FeatureRig> => {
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

  it('takes a feature made with change new through brief, design and slices to registered tasks', async () => {
    const rig = await newRig();
    rig.setScript(happyPath(rig));
    rig.createChange(ID, 'Broker recut');
    const { page, problems } = await rig.open(await chromiumOnce());
    const card = boardCard(page);
    await card.locator('.fc-marker').waitFor();
    assert.equal(await card.locator('xpath=ancestor::div[@data-lane]').getAttribute('data-lane'), 'brief', 'the card is in the lane of its step');
    await page.locator('a.nav-link', { hasText: 'Features' }).locator('.nav-count', { hasText: '1' }).waitFor();
    await card.click();
    await stepOf(page, 'brief', '.fstep-shown').waitFor();
    assert.equal(await stepOf(page, 'design').getAttribute('aria-disabled'), 'true', 'a step that is not reached cannot be opened');

    for (const [doc, approve, next] of [['brief', 'Approve: this is what I want', 'design'], ['design', 'Approve: build it this way', 'slices'], ['slices', 'Approve: cut it into these parts', null]] as const) {
      await writeDocument(page, doc, `Write the ${doc} of the broker recut.`);
      await visibleDocument(page).getByRole('button', { name: approve }).click();
      if (next === null) {
        await visibleDocument(page).locator('.doc-approved').waitFor();
      } else {
        await stepOf(page, next, '.fstep-shown').waitFor();
        await stepOf(page, doc, '[data-state="done"]').waitFor();
      }
    }

    // The slices are approved: the page offers the registration, and registering makes the parts and moves the page to the building step.
    await visibleDocument(page).getByRole('button', { name: 'Create the parts' }).click();
    await visibleFeature(page).locator('.feature-notice-ok', { hasText: 'The tasks are registered' }).waitFor();
    await stepOf(page, 'build', '.fstep-shown').waitFor();
    // The snapshot of this rig comes from the recorded stand-in CLI, which knows no registered part, so the board of the step is empty here.
    await visibleFeature(page).locator('.parts-section .board').waitFor();
    assertQuiet(problems);
  });

  /** A feature whose brief the writer wrote and the reviewer found clean, with its document view open. */
  const cleanBrief = async (rig: FeatureRig, size?: { width: number; height: number }): Promise<{ page: Page; problems: string[] }> => {
    rig.createChange(ID, 'Broker recut');
    const { page, problems } = await rig.open(await chromiumOnce(), size === undefined ? {} : { size });
    await boardCard(page).click();
    await writeDocument(page, 'brief', 'A broker between two systems.');
    return { page, problems };
  };

  it('shows plainly that a model works: who, on which round and for how long', async () => {
    const rig = await newRig();
    const copy = [{ from: join(rig.fixture, 'changes', ID, 'proposal.md'), to: BRIEF_FILE }];
    rig.setScript([
      { when: ['Write the brief of change'], answers: [{ sleep: 8000, copy, text: 'Wrote it.' }] },
      { when: ['Review the brief of change'], answers: [{ text: clean() }] },
    ]);
    rig.createChange(ID, 'Broker recut');
    const { page, problems } = await rig.open(await chromiumOnce(), {});
    await boardCard(page).click();
    const view = visibleDocument(page);
    await view.getByLabel('A note about what it does').fill('A broker between two systems.');
    await view.getByRole('button', { name: 'Write what it does' }).click();
    const band = view.locator('.doc-working');
    await band.getByText('The writer is writing the brief.').waitFor();
    await band.locator('[data-since]', { hasText: /\d+ s/u }).waitFor();
    await band.getByRole('button', { name: 'Stop' }).waitFor();
    await band.getByText('What it is doing').waitFor();
    await page.screenshot({ path: join(SHOTS, 'document-working-desktop.png') });
    await view.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor({ timeout: 60_000 });
    assert.equal(await band.count(), 0);
    assertQuiet(problems);
  });

  it('shows what a round used, what the step used and what the whole feature used, also on a phone', async () => {
    const rig = await newRig();
    const writerUse = { input: 84120, output: 6310, cost: 0.41 };
    const reviewerUse = { input: 12400, output: 900, cost: 0 };
    rig.setScript(briefSteps(rig, [clean()]).map((step) => {
      const usage = step.when[0]?.startsWith('Write') === true ? writerUse : reviewerUse;
      return { ...step, answers: step.answers.map((answer) => ({ ...answer, usage })) };
    }));
    const { page, problems } = await cleanBrief(rig, PHONE);
    const head = visibleFeature(page).locator('.feature-use');
    await head.getByText('Model use so far: 96,520 in, 7,210 out, cache use not reported, about $0.41').waitFor();
    assert.ok(await head.isVisible());
    const view = visibleDocument(page);
    await view.locator('.doc-technical > summary').click();
    const technical = view.locator('.doc-technical');
    await technical.locator('.step-use', { hasText: 'This step used 96,520 tokens in, 7,210 out, cache use not reported, about $0.41.' }).waitFor();
    await technical.locator('.round-use', { hasText: 'Writer: 84,120 tokens in, 6,310 out, cache use not reported, about $0.41 · Reviewer: 12,400 in, 900 out, cache use not reported' }).waitFor();
    assert.equal(await technical.locator('.round-use').innerText(), 'Writer: 84,120 tokens in, 6,310 out, cache use not reported, about $0.41 · Reviewer: 12,400 in, 900 out, cache use not reported', 'the reviewer priced nothing, so no cost is shown for it');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `the page scrolls sideways by ${String(overflow)}px on a phone`);
    await page.screenshot({ path: join(SHOTS, 'feature-use-phone.png'), fullPage: true });
    assertQuiet(problems);
  });

  it('comments on a selected phrase, shows the proposal as old and new text, and applies it only when taken', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [clean()], [{ when: ['The operator selected a passage'], answers: [{ text: proposal({ explanation: 'Say it plainly.', file: BRIEF_FILE, old: PHRASE, new: 'serial lifecycle' }) }] }]));
    const { page, problems } = await cleanBrief(rig);
    const view = visibleDocument(page);
    await view.locator('.doc-block-body', { hasText: PHRASE }).first().evaluate((node, phrase) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
        const at = (text.textContent ?? '').indexOf(phrase);
        if (at >= 0) {
          const range = document.createRange();
          range.setStart(text, at);
          range.setEnd(text, at + phrase.length);
          const selection = document.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return;
        }
      }
    }, PHRASE);
    await view.getByRole('button', { name: 'Comment on this', exact: true }).click();
    await view.getByLabel('Your comment on the quoted text').fill('Plain words, please.');
    await view.getByRole('button', { name: 'Send to the writer' }).click();
    const thread = view.locator('article.thread', { hasText: 'Plain words, please.' });
    await thread.getByRole('button', { name: 'Use this text' }).waitFor();
    // The comment stays visible under its passage, with where the writer is and a way to its proposal.
    const mark = view.locator('.doc-mark', { hasText: 'You: Plain words, please.' });
    await mark.getByText('The writer proposes a change: your turn.').waitFor();
    await mark.getByRole('button', { name: 'Show the proposal' }).click();
    await thread.locator('.diff-del', { hasText: PHRASE }).waitFor();
    await thread.locator('.diff-add', { hasText: 'serial lifecycle' }).waitFor();
    assert.equal(readFileSync(join(rig.project, BRIEF_FILE), 'utf8').includes('serial lifecycle'), false);
    await page.screenshot({ path: join(SHOTS, 'document-proposal-desktop.png') });
    await thread.getByRole('button', { name: 'Use this text' }).click();
    await view.locator('.doc-block-body', { hasText: 'serial lifecycle' }).first().waitFor();
    assert.equal(readFileSync(join(rig.project, BRIEF_FILE), 'utf8').includes('serial lifecycle'), true);
    await view.getByRole('button', { name: /^Approve:/u }).waitFor();
    assertQuiet(problems);
  });

  it('explains a small remark and fixes it in one more round, which the operator starts with one button', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [findings(finding('F1', 'P4', 'Name the broker')), clean()]));
    const { page, problems } = await cleanBrief(rig);
    const view = visibleDocument(page);
    const below = view.locator('.finding-card', { hasText: 'Name the broker' });
    // The remark asks for no answer: the page says so, offers only to leave it, and names what one more round does on its button.
    await view.getByText('They need no answer from you').waitFor();
    await below.getByRole('button', { name: 'Leave this one as it is' }).waitFor();
    await view.getByRole('button', { name: 'Fix the 1 open point and check again' }).click();
    await view.locator('details.doc-technical > summary').click();
    await view.locator('details.doc-technical details', { hasText: 'Round 2' }).waitFor({ timeout: 60_000 });
    await below.waitFor({ state: 'detached', timeout: 60_000 });
    await view.locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor({ timeout: 60_000 });
    // The rounds read as sentences, newest first, with the remarks of the first round under their own heading.
    const technical = view.locator('details.doc-technical');
    const rounds = technical.locator('details.round');
    assert.match((await rounds.first().locator('summary').textContent()) ?? '', /Round 2.*nothing found/u);
    assert.equal(await rounds.nth(1).evaluate((node) => node.hasAttribute('open')), false);
    await rounds.nth(1).locator('summary').click();
    await rounds.nth(1).getByText('Small remarks, fixed along in the next round (1)').waitFor();
    await technical.getByText('File and version').waitFor();
    // Of the page, not of the block: the block is drawn again when the page learns something, and a picture of a replaced element fails.
    await page.screenshot({ path: join(SHOTS, 'document-technical-desktop.png'), fullPage: true });
    assertQuiet(problems);
  });

  it('refuses to approve a document that changed after the page loaded it, and approves the new version deliberately', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [clean()]));
    const { page, problems } = await cleanBrief(rig);
    const view = visibleDocument(page);
    const file = join(rig.project, BRIEF_FILE);
    // A read that was already on its way when the file changes would bring the change to the page; let the page settle first: no read
    // of this document is running and none has started for a while.
    let reading = 0;
    let lastRead = Date.now();
    const isRead = (url: string, method: string): boolean => method === 'GET' && url.endsWith(`/features/${ID}/brief`);
    page.on('request', (request) => {
      if (isRead(request.url(), request.method())) {
        reading += 1;
        lastRead = Date.now();
      }
    });
    const ended = (request: { url(): string; method(): string }): void => {
      if (isRead(request.url(), request.method())) {
        reading = Math.max(0, reading - 1);
        lastRead = Date.now();
      }
    };
    page.on('requestfinished', ended);
    page.on('requestfailed', ended);
    await eventually(() => reading === 0 && Date.now() - lastRead > 800, 20_000);
    // The page must still show the old version when the button is pressed: a file change reaches it by itself within moments, and then
    // the button is rightly off ("read the new version first"). Holding back the page's reads makes the click land first, every time.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/projects/alpha/features/${ID}/brief`, async (route) => {
      if (route.request().method() === 'GET') {
        await held;
      }
      await route.continue();
    });
    writeFileSync(file, `${readFileSync(file, 'utf8')}\nOne more line added by hand.\n`);
    await Promise.all([
      page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/approve')),
      view.getByRole('button', { name: /^Approve:/u }).click(),
    ]);
    release();
    await visibleFeature(page).locator('.feature-notice', { hasText: 'changed after you opened it' }).waitFor();
    await visibleDocument(page).locator('.doc-block-body', { hasText: 'One more line added by hand.' }).first().waitFor();
    assert.equal(await view.locator('.doc-states .pill', { hasText: 'approved' }).count(), 0);
    await page.screenshot({ path: join(SHOTS, 'document-changed-desktop.png') });
    await view.getByRole('button', { name: /^Approve:/u }).click();
    await stepOf(page, 'brief', '[data-state="done"]').waitFor();
    assert.deepEqual(problems.filter((line) => !line.includes('status of 422')), []);
  });

  it('shows one notice with the server message when the CLI is too old', async () => {
    const rig = await newRig({ oldCli: true });
    const { page, problems } = await rig.open(await chromiumOnce());
    const notice = visibleView(page).locator('.feature-unsupported', { hasText: 'upgrade the CLI' });
    await notice.waitFor();
    assert.equal(await visibleView(page).locator('.feature-unsupported').count(), 1);
    await page.screenshot({ path: join(SHOTS, 'features-old-cli-desktop.png') });
    assert.deepEqual(problems.filter((line) => !line.includes('501') && !line.includes('422') && !line.includes('409')), []);
  });

  it('puts a card in the inbox for a document that waits, grouped under its feature, linking to it', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [clean()]));
    const { page, problems } = await cleanBrief(rig);
    await page.goto(`${new URL(page.url()).origin}/p/alpha/inbox`);
    const group = page.locator(`.view:not([hidden]) .inbox-group[data-group="feature:${ID}"]`);
    await group.waitFor();
    assert.equal(await group.locator('.phase-badge').innerText(), 'PRODUCT');
    await group.locator('.turn-item').getByRole('link', { name: 'Read it and decide' }).click();
    await visibleDocument(page).locator('button:not([disabled])', { hasText: /^Approve/u }).waitFor();
    assert.match(page.url(), new RegExp(`/p/alpha/features/${ID}/brief$`, 'u'));
    assertQuiet(problems);
  });

  it('draws both views in both themes at desktop and phone width without horizontal scroll', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [findings(finding('F1', 'P4', 'Name the broker')), clean()], [{ when: ['The operator selected a passage'], answers: [{ text: proposal({ explanation: 'Say it plainly.', file: BRIEF_FILE, old: PHRASE, new: 'serial lifecycle' }) }] }]));
    const first = await cleanBrief(rig);
    const root = new URL(first.page.url()).origin;
    const comment = visibleDocument(first.page);
    await comment.locator('.doc-block-body', { hasText: PHRASE }).first().locator('xpath=..').getByRole('button', { name: /^Comment on this block/u }).click();
    await comment.getByLabel('Your comment on the quoted text').fill('Plain words, please.');
    await comment.locator('.doc-note-form').getByRole('button', { name: 'Send to the writer' }).click();
    await comment.locator('article.thread', { hasText: 'Plain words' }).getByRole('button', { name: 'Use this text' }).waitFor();
    for (const scheme of ['dark', 'light'] as const) {
      for (const [name, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        const { page, context, problems } = await rig.open(await chromiumOnce(), { size, scheme, path: '/p/alpha' });
        await boardCard(page).waitFor();
        await page.screenshot({ path: join(SHOTS, `features-${scheme}-${name}.png`), fullPage: true });
        await page.goto(`${root}/p/alpha/features/${ID}/brief`);
        await visibleDocument(page).locator('article.thread').waitFor();
        await page.screenshot({ path: join(SHOTS, `document-${scheme}-${name}.png`), fullPage: true });
        for (const path of ['', `/features/${ID}/brief`]) {
          await page.goto(`${root}/p/alpha${path}`);
          await page.locator('h1.view-title:visible').first().waitFor();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(overflow <= 0, `${path} scrolls sideways by ${String(overflow)}px at ${name} in ${scheme}`);
        }
        assert.deepEqual(problems.filter((line) => !line.includes('status of 4')), []);
        await context.close();
      }
    }
  });

  it('asks for the features only on the Features board and the page of a feature, so a daemon without the loop sees no request', async () => {
    const rig = await newRig();
    const { page, problems } = await rig.open(await chromiumOnce(), { path: '/p/alpha/inbox' });
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    for (const view of ['/inbox', '/tasks', '/runs', '/usage']) {
      await page.goto(`${new URL(page.url()).origin}/p/alpha${view}`);
      await page.locator('h1.view-title:visible').first().waitFor();
    }
    await page.waitForTimeout(500);
    assert.deepEqual(asked.filter((path) => path.includes('/features') && path.startsWith('/api/')), []);
    assertQuiet(problems);
  });
});
