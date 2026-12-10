import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';

export const FIXTURES = fileURLToPath(new URL('../../src/tinysdd/fixtures/', import.meta.url));
export const FIXTURE_PROJECT = join(FIXTURES, 'project', 'dot-tinysdd');

const EXECUTABLE_MODE = 0o755;

export type StubMode = 'replay' | 'error' | 'invalid-json' | 'not-envelope' | 'hang' | 'exit-nonzero' | 'locked';

export interface StubControl {
  readonly mode: StubMode;
  /** Fixture per command (`status`, `next`, `phase status`, ...), relative to the fixtures folder. */
  readonly replay: Readonly<Record<string, string>>;
  /** For `locked`: how many calls answer LOCKED before the replay starts. */
  readonly lockedTimes: number;
  readonly errorCode: string;
  /** Commands (`worker start`, ...) that answer an error envelope with this code while the others replay; for a failure between two steps. */
  readonly failing: Readonly<Record<string, string>>;
  /** Wait this long before answering, to make calls overlap. */
  readonly delayMs: number;
  /** Commands (`worker events`) answered by running this script (the real CLI) with the same arguments. */
  readonly passthrough: Readonly<Record<string, string>>;
}

const DONE = 'handmade-action-done.json';

const DEFAULT_REPLAY: Readonly<Record<string, string>> = {
  status: 'status.json',
  next: 'next.json',
  'phase status': 'phase-status.json',
  'usage report': 'usage-report.json',
  'feature report': 'feature-report.json',
  worker: 'handmade-worker-help-new.json',
  'worker set --help': 'handmade-worker-set-help-new.json',
  change: 'handmade-change-help.json',
  'change list': 'handmade-change-list-empty.json',
  'worker status': 'handmade-worker-status-finished.json',
  'config show': 'config-show.json',
  models: 'handmade-models.json',
  'task approve': DONE,
  'task apply': DONE,
  'task verify': 'handmade-verify-passed.json',
  'task review': DONE,
  'feature accept': DONE,
  'worker start': 'handmade-worker-start.json',
  'worker stop': 'handmade-worker-stop.json',
};

/** A stand-in for the tinysdd CLI: replays recorded output, or misbehaves as `control.json` says. */
const STUB_SOURCE = String.raw`#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const control = JSON.parse(readFileSync(join(here, 'control.json'), 'utf8'));
const argv = process.argv.slice(2);
appendFileSync(join(here, 'calls.jsonl'), JSON.stringify(argv) + '\n');
const words = [];
const rest = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--project') i += 1;
  else if (argv[i] !== '--json') rest.push(argv[i]);
}
for (const token of rest) {
  if (token.startsWith('--')) break;
  words.push(token);
}
const key = words.join(' ') + (words.length > 1 && rest.includes('--help') ? ' --help' : '');
const send = (text, code = 0) => { process.stdout.write(text + '\n'); process.exitCode = code; };
const errorEnvelope = (code) => JSON.stringify({ ok: false, error: { code, message: 'stub says ' + code, details: { owner: { pid: 1 } } } });
const countFile = join(here, 'locked.count');
const log = (what) => appendFileSync(join(here, 'timeline.log'), what + ' ' + key + '\n');
const replay = () => {
  const real = (control.passthrough ?? {})[key];
  if (real) {
    const ran = spawnSync(process.execPath, [real, ...argv], { encoding: 'utf8' });
    process.stdout.write(ran.stdout);
    process.stderr.write(ran.stderr);
    process.exitCode = ran.status ?? 1;
  } else if (control.replay[key] === undefined) send(errorEnvelope('STUB_HAS_NO_RECORDING'), 1);
  else send(readFileSync(resolve(control.fixtures, control.replay[key]), 'utf8').trim());
};

const respond = () => {
if (control.mode === 'hang') {
  writeFileSync(join(here, 'hang.pid'), String(process.pid));
  setInterval(() => {}, 1000);
} else if ((control.failing ?? {})[key]) send(errorEnvelope(control.failing[key]), 1);
else if (control.mode === 'error') send(errorEnvelope(control.errorCode), 1);
else if (control.mode === 'invalid-json') send('this is { not json');
else if (control.mode === 'not-envelope') send('{"hello":"world"}');
else if (control.mode === 'exit-nonzero') { process.stderr.write('boom happened\n'); process.exitCode = 3; }
else if (control.mode === 'locked') {
  const seen = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0;
  if (seen < control.lockedTimes) { writeFileSync(countFile, String(seen + 1)); send(errorEnvelope('LOCKED'), 1); }
  else replay();
} else replay();
};
log('start');
setTimeout(() => { respond(); log('end'); }, control.delayMs);
`;

export interface Stub {
  readonly path: string;
  readonly directory: string;
  set(control: Partial<StubControl>): void;
  /** Argument lists of every call so far. */
  calls(): string[][];
  hangPid(): number | undefined;
  /** The most calls of one command (`next`, ...) that were in flight at the same time. */
  maxConcurrent(command: string): number;
}

export function createStub(directory: string = makeTempDir()): Stub {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'tinysdd.mjs');
  writeFileSync(path, STUB_SOURCE);
  chmodSync(path, EXECUTABLE_MODE);
  const base: StubControl = { mode: 'replay', replay: DEFAULT_REPLAY, lockedTimes: 0, errorCode: 'STUB_ERROR', failing: {}, delayMs: 0, passthrough: {} };
  const write = (control: StubControl): void => {
    writeFileSync(join(directory, 'control.json'), JSON.stringify({ ...control, fixtures: FIXTURES }));
  };
  write(base);
  appendFileSync(join(directory, 'calls.jsonl'), '');
  let current = base;
  return {
    path,
    directory,
    set(control) {
      current = { ...current, ...control, replay: { ...current.replay, ...control.replay }, passthrough: { ...current.passthrough, ...control.passthrough }, failing: control.failing ?? current.failing };
      write(current);
    },
    calls() {
      return readFileSync(join(directory, 'calls.jsonl'), 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line): unknown => JSON.parse(line))
        .map((parsed) => (Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []));
    },
    maxConcurrent(command) {
      const file = join(directory, 'timeline.log');
      let open = 0;
      let most = 0;
      for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
        if (line === `start ${command}`) {
          open += 1;
          most = Math.max(most, open);
        } else if (line === `end ${command}`) {
          open -= 1;
        }
      }
      return most;
    },
    hangPid() {
      const file = join(directory, 'hang.pid');
      return existsSync(file) ? Number(readFileSync(file, 'utf8')) : undefined;
    },
  };
}

export function fixtureText(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}

/** The `data` of a recorded envelope, for parser tests. */
export function fixtureData(name: string): unknown {
  const envelope: unknown = JSON.parse(fixtureText(name));
  return isRecord(envelope) ? envelope['data'] : undefined;
}

/** A temporary project whose `.tinysdd` is a copy of the recorded fixture project. */
export function makeFixtureProject(): string {
  const project = makeTempDir();
  cpSync(FIXTURE_PROJECT, join(project, '.tinysdd'), { recursive: true });
  return project;
}

/** The real CLI of this checkout, for a stub command that passes through to it. */
export const REAL_CLI = fileURLToPath(new URL('../../../bin/tinysdd.mjs', import.meta.url));

export const FIXTURE_LAUNCH_ID = 'launch-11111111-1111-1111-1111-111111111111';
