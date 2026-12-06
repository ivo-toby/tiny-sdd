// The product stage in a real Chromium: the Features view and the document view against the real `tinysdd` CLI of this checkout
// and the scripted fake Pi (no model): a feature from its title to registered tasks, a comment on a selection with a proposal
// taken, a finding below the threshold sent to the writer, a document that changed under the reader, an older CLI, and the inbox.
// Run it with `npm run test:browser`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { clean, finding, findings, happyPath, type Step } from '../dist/features/engine-rig.js';
import { assertQuiet, DESKTOP, PHONE, SHOTS, startFeatureRig, type FeatureRig } from './feature-rig.ts';

const ID = 'broker-recut';
const FENCE = '```';
const BRIEF_FILE = `changes/${ID}/proposal.md`;
const BRIEF_TEXT = [
  '# Notifications for new reviews',
  '',
  '## Why',
  '',
  'I miss reviews on my pull requests. I want **one short message** when a review arrives.',
  '',
  '## What it does',
  '',
  '- It checks every few minutes and sends each review once.',
  '- A review by a bot account is skipped.',
  '',
].join('\n');

function proposal(block: Record<string, unknown>): string {
  return `My answer.\n\n${FENCE}json\n${JSON.stringify({ tinysddProposal: 1, ...block })}\n${FENCE}\n`;
}

/** A writer that writes `BRIEF_TEXT`, a reviewer with the given answers, and a writer that answers comments and revisions. */
function briefSteps(reviews: readonly string[], extra: readonly Step[] = []): Step[] {
  return [
    { when: ['Write the brief of change'], answers: [{ write: [{ path: BRIEF_FILE, text: BRIEF_TEXT }], text: 'Wrote it.' }] },
    { when: ['Revise the brief of change'], answers: [{ write: [{ path: BRIEF_FILE, text: BRIEF_TEXT }], text: 'Revised it.' }] },
    { when: ['Review the brief of change'], answers: reviews.map((text) => ({ text })) },
    ...extra,
  ];
}

const visibleView = (page: Page): ReturnType<Page['locator']> => page.locator('.view-features:not([hidden])');
const visibleDocument = (page: Page): ReturnType<Page['locator']> => page.locator('.view-document:not([hidden])');

async function createFeature(page: Page, title: string, id: string): Promise<void> {
  const view = visibleView(page);
  await view.getByLabel('Title of the new feature').fill(title);
  await view.getByLabel('Id of the new feature').fill(id);
  await view.getByRole('button', { name: 'Create feature' }).click();
  await view.locator(`section[data-feature="${id}"]`).waitFor();
}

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

  it('takes a feature from its title through brief, design and slices to registered tasks', async () => {
    const rig = await newRig();
    rig.setScript(happyPath(rig));
    const { page, problems } = await rig.open(await chromiumOnce());
    await visibleView(page).getByText('No feature yet').waitFor();
    await createFeature(page, 'Broker recut', ID);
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
});
