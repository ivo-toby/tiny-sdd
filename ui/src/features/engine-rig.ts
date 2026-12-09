import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakePi } from '../conversations/fake-pi.js';
import { createPiHarnessFactory } from '../conversations/pi-harness.js';
import { FakeProject, makeClock } from '../review/engine-fixtures.js';
import type { ReviewConfig, ReviewerConfig } from '../review/settings.js';
import { makeTempDir } from '../testing.js';
import { createTinysddClient, type TinysddClient } from '../tinysdd/client.js';
import { REAL_CLI } from '../tinysdd/stub-binary.js';
import { FeatureEngine } from './engine.js';
import type { FeatureClient, FeatureConfig } from './ports.js';
import { createSupportProbe } from './support.js';

export const PROJECT = 'alpha';
export const ID = 'broker-recut';
export const WRITER_PROMPT = fileURLToPath(new URL('./writer-prompt.md', import.meta.url));
export const INTERVIEW_PROMPT = fileURLToPath(new URL('./interview-prompt.md', import.meta.url));
export const REVIEWER_PROMPT = fileURLToPath(new URL('./doc-reviewer-prompt.md', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../../examples/artifact-format/', import.meta.url));
const FENCE = '```';

export interface Step {
  readonly when: readonly string[];
  readonly answers: readonly Answer[];
}

export interface Answer {
  readonly copy?: readonly { readonly from: string; readonly to: string }[];
  readonly write?: readonly { readonly path: string; readonly text: string }[];
  readonly text?: string;
  /** What the fake's model call reports; the default is 120 in, 30 out, $0.0021. `cost: 0` is a model that prices nothing. */
  readonly usage?: { readonly input?: number; readonly output?: number; readonly cacheRead?: number; readonly cacheWrite?: number; readonly cost?: number };
  readonly hang?: boolean;
  readonly sleep?: number;
}

export interface FeatureRigOptions {
  readonly documentReviewer?: ReviewerConfig | undefined;
  readonly controller?: { readonly provider: string; readonly model: string } | undefined;
  /** No `controller` setting at all, as on a daemon that never configured one. */
  readonly noController?: boolean;
  readonly review?: ReviewConfig;
  readonly client?: (real: FeatureClient) => FeatureClient;
  readonly git?: boolean;
  /** A stand-in binary for `change --help`, to play an older CLI. */
  readonly supportBinary?: string;
  readonly runTimeoutMs?: number;
  readonly from?: FeatureRig;
}

export interface FeatureRig {
  readonly root: string;
  readonly repo: string;
  readonly dataDir: string;
  readonly fixture: string;
  readonly scriptFile: string;
  readonly project: FakeProject;
  readonly engine: FeatureEngine;
  readonly announced: string[];
  readonly real: FeatureClient;
  readonly options: FeatureRigOptions;
}

function rewrite(directory: string): void {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      rewrite(path);
    } else {
      const text = readFileSync(path, 'utf8');
      if (text.includes('examples/artifact-format/')) {
        writeFileSync(path, text.replaceAll('examples/artifact-format/', ''));
      }
    }
  }
}

function git(repo: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
}

/** The artifact-format example as a place to copy documents from: the writer of a test copies the files of a finished change. */
export function prepareFixture(root: string): string {
  const fixture = join(root, 'fixture');
  cpSync(FIXTURE, fixture, { recursive: true });
  rewrite(fixture);
  return fixture;
}

function prepareRepo(root: string, fixture: string, withGit: boolean): string {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  if (withGit) {
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.email', 'a@b.c');
    git(repo, 'config', 'user.name', 'test');
  }
  for (const name of ['specs', 'src', 'tests', 'README.md']) {
    cpSync(join(fixture, name), join(repo, name), { recursive: true });
  }
  execFileSync(process.execPath, [REAL_CLI, '--json', '--project', repo, 'init'], { stdio: 'ignore' });
  return repo;
}

function configOf(rig: Pick<FeatureRigOptions, 'controller' | 'documentReviewer' | 'review' | 'noController'>, piBin: string, skillPath: string): FeatureConfig {
  const controller = rig.controller ?? { provider: 'writer-provider', model: 'writer-model' };
  return {
    controller: () => (rig.noController === true ? undefined : { piBin, ...controller, skillPath, envPassthrough: ['FAKE_PI_SCRIPT'] }),
    documentReviewer: rig.documentReviewer ?? { provider: 'reviewer-provider', model: 'reviewer-model', piBin, envPassthrough: ['FAKE_PI_SCRIPT'] },
    review: rig.review ?? {},
  };
}

/** The fake Pi, a skill folder and the script file of a rig; a restart keeps the script. */
function scaffold(root: string): { readonly piBin: string; readonly skillPath: string; readonly scriptFile: string } {
  const skillPath = join(root, 'skill');
  mkdirSync(skillPath, { recursive: true });
  writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: tinysdd\ndescription: test\n---\n');
  const scriptFile = join(root, 'script.json');
  if (!existsSync(scriptFile)) {
    writeFileSync(scriptFile, JSON.stringify({ steps: [] }));
  }
  return { piBin: createFakePi(root), skillPath, scriptFile };
}

/** Where a rig lives: new folders, or the ones of the rig it restarts. */
function locations(options: FeatureRigOptions): { readonly root: string; readonly fixture: string; readonly repo: string } {
  if (options.from !== undefined) {
    return options.from;
  }
  const root = makeTempDir();
  const fixture = prepareFixture(root);
  return { root, fixture, repo: prepareRepo(root, fixture, options.git !== false) };
}

function probeClient(options: FeatureRigOptions, real: TinysddClient): TinysddClient {
  return options.supportBinary === undefined ? real : createTinysddClient({ binary: options.supportBinary, timeoutMs: 20_000 });
}

/** One daemon's worth of document loop around a git project, the real CLI of this checkout and the fake Pi driven by a script file. */
export function makeFeatureRig(options: FeatureRigOptions = {}): FeatureRig {
  const { root, fixture, repo } = locations(options);
  const dataDir = join(root, 'data');
  const { piBin, skillPath, scriptFile } = scaffold(root);
  const project = options.from?.project ?? new FakeProject({ id: PROJECT, name: PROJECT, path: repo, addedAt: '2026-01-01T00:00:00.000Z' }, repo);
  const timeout = options.runTimeoutMs === undefined ? {} : { runTimeoutMs: options.runTimeoutMs };
  const real = createTinysddClient({ binary: REAL_CLI, timeoutMs: 20_000 });
  const announced: string[] = [];
  const engine = new FeatureEngine({
    dataDir,
    client: (options.client ?? ((client) => client))(real),
    support: createSupportProbe({ client: probeClient(options, real), binary: { path: options.supportBinary ?? REAL_CLI, version: 'test' } }),
    projects: { list: () => [project], get: (id) => (id === PROJECT ? project : undefined) },
    factory: createPiHarnessFactory({ graceMs: 300 }),
    writerPromptFile: WRITER_PROMPT,
    reviewerPromptFile: REVIEWER_PROMPT,
    interviewPromptFile: INTERVIEW_PROMPT,
    env: { PATH: process.env['PATH'], HOME: root, FAKE_PI_SCRIPT: scriptFile },
    config: configOf(options, piBin, skillPath),
    now: makeClock(),
    announce: (line) => announced.push(line),
    skipSkillCheck: true,
    ...timeout,
  });
  return { root, repo, dataDir, fixture, scriptFile, project, engine, announced, real, options };
}

export function setScript(rig: FeatureRig, steps: readonly Step[]): void {
  writeFileSync(rig.scriptFile, JSON.stringify({ steps }));
  writeFileSync(`${rig.scriptFile}.counts.json`, '{}');
}

/** Every file under a folder of the fixture, as copy entries into the project. */
export function copyAll(rig: Pick<FeatureRig, 'fixture'>, from: string, to: string): { readonly from: string; readonly to: string }[] {
  const base = join(rig.fixture, from);
  const walk = (directory: string): string[] => readdirSync(directory).flatMap((name) => (statSync(join(directory, name)).isDirectory() ? walk(join(directory, name)) : [join(directory, name)]));
  return walk(base).map((file) => ({ from: file, to: join(to, relative(base, file)) }));
}

export function clean(summary = 'Nothing found.'): string {
  return `I read the files.\n\n${FENCE}json\n${JSON.stringify({ tinysddReview: 1, verdict: 'clean', summary, findings: [] })}\n${FENCE}\n`;
}

export function finding(id: string, severity: string, title = `Problem ${id}`): Record<string, unknown> {
  return { id, class: severity, file: `changes/${ID}/proposal.md`, line: 1, title, wrong: 'it is vague', expected: 'it is specific', why: 'a small model needs it' };
}

export function findings(...items: Record<string, unknown>[]): string {
  return `I read the files.\n\n${FENCE}json\n${JSON.stringify({ tinysddReview: 1, verdict: 'findings', summary: 'Problems found.', findings: items })}\n${FENCE}\n`;
}

/** The writer and the reviewer of every document of the fixture change, each clean on the first round. */
export function happyPath(rig: Pick<FeatureRig, 'fixture'>, skippedDesign = false): Step[] {
  const folder = `changes/${ID}`;
  const source = folder;
  const brief = [{ from: join(rig.fixture, source, 'proposal.md'), to: `${folder}/proposal.md` }];
  const design = ['design.md', 'feature-checks.json'].map((name) => ({ from: join(rig.fixture, source, name), to: `${folder}/${name}` }));
  const descriptor = readFileSync(join(rig.fixture, source, 'change.json'), 'utf8');
  // After a skipped design the slices writer replaces the placeholder checks with the real ones, as the writer message allows.
  const checks = skippedDesign ? [{ from: join(rig.fixture, source, 'feature-checks.json'), to: `${folder}/feature-checks.json` }] : [];
  const slices = [...checks, ...copyAll(rig, `${source}/deltas`, `${folder}/deltas`), ...copyAll(rig, `${source}/slices`, `${folder}/slices`)];
  return [
    { when: ['Write the brief'], answers: [{ copy: brief, text: 'Wrote proposal.md.' }] },
    { when: ['Write the design'], answers: [{ copy: design, text: 'Wrote design.md and feature-checks.json.' }] },
    { when: ['Write the slices'], answers: [{ copy: slices, write: [{ path: `${folder}/change.json`, text: descriptor }], text: 'Wrote change.json and the slices.' }] },
    { when: ['Review the brief'], answers: [{ text: clean() }] },
    { when: ['Review the design'], answers: [{ text: clean() }] },
    { when: ['Review the slices'], answers: [{ text: clean() }] },
  ];
}

const POLL_MS = 10;
const MAX_DUMP = 3000;
const ATTEMPTS = 1000;

/** Runs the engine's passes until the condition holds; a test that never gets there fails with the stored loops. */
export async function until(rig: FeatureRig, condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    rig.engine.request(PROJECT);
    await Promise.race([rig.engine.idle(PROJECT), new Promise((resolve) => setTimeout(resolve, POLL_MS))]);
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  const feature = rig.engine.get(`${PROJECT}\u0000${ID}`);
  throw new Error(`gave up waiting for ${what}: ${JSON.stringify(Object.values(feature?.docs ?? {}).map((loop) => ({ doc: loop.doc, state: loop.state, reason: loop.reason, rounds: loop.rounds.map((round) => ({ n: round.n, writer: round.writer.state, wf: round.writer.failure, validation: round.validation, review: round.review.state, rf: round.review.failure })) })), null, 1).slice(0, MAX_DUMP)}; ${rig.announced.join('; ')}`);
}

export function loopState(rig: FeatureRig, doc: 'brief' | 'design' | 'slices', id = ID): string {
  return rig.engine.get(`${PROJECT}\u0000${id}`)?.docs[doc]?.state ?? 'none';
}

export function target(doc: 'brief' | 'design' | 'slices', id = ID): { readonly projectId: string; readonly featureId: string; readonly doc: 'brief' | 'design' | 'slices' } {
  return { projectId: PROJECT, featureId: id, doc };
}

/** The messages the scripted Pi received, oldest first. */
export function receivedMessages(rig: FeatureRig): string[] {
  const file = `${rig.scriptFile}.messages.jsonl`;
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').map((line): string => String(JSON.parse(line))) : [];
}

/** The interviewer's question block, as the model ends its turn. */
export function asks(question: string, options: readonly string[] = ['Yes', 'No'], estimate?: number): string {
  const block = { tinysddInterview: 1, status: 'question', question, options, ...(estimate === undefined ? {} : { estimate }) };
  return `Let me ask.\n\n${FENCE}json\n${JSON.stringify(block)}\n${FENCE}\n`;
}

/** The interviewer's final block: it knows enough. */
export function finishes(extra: Record<string, unknown> = {}): string {
  const block = { tinysddInterview: 1, status: 'done', title: 'Broker recut', id: ID, summary: 'Enough is known.', ...extra };
  return `Enough.\n\n${FENCE}json\n${JSON.stringify(block)}\n${FENCE}\n`;
}

