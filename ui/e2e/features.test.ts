// The product stage in a real Chromium: the Features view and the document view against the real `tinysdd` CLI of this checkout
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
const visibleDocument = (page: Page): ReturnType<Page['locator']> => page.locator('.view-document:not([hidden])');

/** Opens the document of the feature from its card, and asks the writer to write it. */
async function writeDocument(page: Page, doc: string, idea: string): Promise<void> {
  const card = visibleView(page).locator(`section[data-feature="${ID}"]`);
  await card.getByRole('link', { name: `Write the ${doc}` }).click();
  const view = visibleDocument(page);
  await view.getByLabel(`What the ${doc} should cover`).fill(idea);
  await view.getByRole('button', { name: `Write the ${doc}` }).click();
  await view.locator('.doc-states .pill', { hasText: 'review clean' }).waitFor({ timeout: 60_000 });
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
    const card = visibleView(page).locator(`section[data-feature="${ID}"]`);
    await card.locator('.badge', { hasText: 'YOUR TURN' }).waitFor();
    await card.getByRole('link', { name: 'Write the brief' }).waitFor();
    await page.locator('a.nav-link', { hasText: 'Features' }).locator('.nav-count', { hasText: '1 yours' }).waitFor();

    for (const [doc, approve] of [['brief', 'Approve brief, go to design'], ['design', 'Approve design, go to slices'], ['slices', 'Approve slices']] as const) {
      await writeDocument(page, doc, `Write the ${doc} of the broker recut.`);
      const view = visibleDocument(page);
      await view.getByRole('button', { name: approve }).click();
      await view.locator('.doc-states .pill', { hasText: 'approved' }).waitFor();
      await view.getByRole('link', { name: '← All features' }).click();
    }

    // The slices are approved: the card offers the registration, and registering makes the tasks.
    await card.getByRole('button', { name: 'Register tasks' }).click();
    await visibleView(page).locator('.feature-notice-ok', { hasText: 'The tasks are registered' }).waitFor();
    await card.getByRole('link', { name: 'Open tasks' }).waitFor();
    await card.locator('.stage-strip .stage-current, .stage-strip .stage-done', { hasText: 'slices' }).waitFor();
    assertQuiet(problems);
  });

  /** A feature whose brief the writer wrote and the reviewer found clean, with its document view open. */
  const cleanBrief = async (rig: FeatureRig, size?: { width: number; height: number }): Promise<{ page: Page; problems: string[] }> => {
    rig.createChange(ID, 'Broker recut');
    const { page, problems } = await rig.open(await chromiumOnce(), size === undefined ? {} : { size });
    await writeDocument(page, 'brief', 'A broker between two systems.');
    return { page, problems };
  };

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
    await thread.getByRole('button', { name: 'Take it' }).waitFor();
    await thread.locator('.diff-del', { hasText: PHRASE }).waitFor();
    await thread.locator('.diff-add', { hasText: 'serial lifecycle' }).waitFor();
    assert.equal(readFileSync(join(rig.project, BRIEF_FILE), 'utf8').includes('serial lifecycle'), false);
    await page.screenshot({ path: join(SHOTS, 'document-proposal-desktop.png') });
    await thread.getByRole('button', { name: 'Take it' }).click();
    await view.locator('.doc-block-body', { hasText: 'serial lifecycle' }).first().waitFor();
    assert.equal(readFileSync(join(rig.project, BRIEF_FILE), 'utf8').includes('serial lifecycle'), true);
    await view.getByRole('button', { name: /^Approve brief/u }).waitFor();
    assertQuiet(problems);
  });

  it('sends a finding below the threshold to the writer, which starts another round', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [findings(finding('F1', 'P4', 'Name the broker')), clean()]));
    const { page, problems } = await cleanBrief(rig);
    const view = visibleDocument(page);
    const below = view.locator('.finding-card', { hasText: 'Name the broker' });
    await below.getByRole('button', { name: 'Send to the writer' }).click();
    await view.locator('details', { hasText: 'Round 2' }).waitFor({ timeout: 60_000 });
    await view.locator('.doc-states .pill', { hasText: 'review clean' }).waitFor({ timeout: 60_000 });
    assert.equal(await view.locator('.finding-card', { hasText: 'Name the broker' }).count(), 0);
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
      view.getByRole('button', { name: /^Approve brief/u }).click(),
    ]);
    release();
    await visibleDocument(page).locator('.feature-notice', { hasText: 'changed after you opened it' }).waitFor();
    await visibleDocument(page).locator('.doc-block-body', { hasText: 'One more line added by hand.' }).first().waitFor();
    assert.equal(await view.locator('.doc-states .pill', { hasText: 'approved' }).count(), 0);
    await page.screenshot({ path: join(SHOTS, 'document-changed-desktop.png') });
    await view.getByRole('button', { name: /^Approve brief/u }).click();
    await view.locator('.doc-states .pill', { hasText: 'approved' }).waitFor();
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

  it('puts a card in the inbox for a document that waits, linking to it', async () => {
    const rig = await newRig();
    rig.setScript(briefSteps(rig, [clean()]));
    const { page, problems } = await cleanBrief(rig);
    await page.goto(`${new URL(page.url()).origin}/p/alpha`);
    const card = page.locator('.view:not([hidden]) .turn-item', { hasText: 'Broker recut' });
    await card.waitFor();
    await card.getByRole('link', { name: /brief/iu }).first().click();
    await visibleDocument(page).locator('.doc-states .pill', { hasText: 'review clean' }).waitFor();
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
    await comment.locator('article.thread', { hasText: 'Plain words' }).getByRole('button', { name: 'Take it' }).waitFor();
    for (const scheme of ['dark', 'light'] as const) {
      for (const [name, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
        const { page, context, problems } = await rig.open(await chromiumOnce(), { size, scheme, path: `/p/alpha/features` });
        await visibleView(page).locator(`section[data-feature="${ID}"]`).waitFor();
        await page.screenshot({ path: join(SHOTS, `features-${scheme}-${name}.png`), fullPage: true });
        await page.goto(`${root}/p/alpha/features/${ID}/brief`);
        await visibleDocument(page).locator('article.thread').waitFor();
        await page.screenshot({ path: join(SHOTS, `document-${scheme}-${name}.png`), fullPage: true });
        for (const path of ['features', `features/${ID}/brief`]) {
          await page.goto(`${root}/p/alpha/${path}`);
          await page.locator('h1.view-title:visible').first().waitFor();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          assert.ok(overflow <= 0, `${path} scrolls sideways by ${String(overflow)}px at ${name} in ${scheme}`);
        }
        assert.deepEqual(problems.filter((line) => !line.includes('status of 4')), []);
        await context.close();
      }
    }
  });

  it('asks for the features only on the Features and Document views, so a daemon without the loop sees no request', async () => {
    const rig = await newRig();
    const { page, problems } = await rig.open(await chromiumOnce(), { path: '/p/alpha' });
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    for (const view of ['', '/tasks', '/runs', '/changes']) {
      await page.goto(`${new URL(page.url()).origin}/p/alpha${view}`);
      await page.locator('h1.view-title:visible').first().waitFor();
    }
    await page.waitForTimeout(500);
    assert.deepEqual(asked.filter((path) => path.includes('/features') && path.startsWith('/api/')), []);
    assertQuiet(problems);
  });
});
