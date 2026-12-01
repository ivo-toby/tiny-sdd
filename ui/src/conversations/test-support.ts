import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir } from '../testing.js';
import { isRecord } from '../result.js';
import { createFakePi, invocationFile } from './fake-pi.js';
import type { ManagerOptions } from './manager.js';
import type { ControllerConfig } from './settings.js';

export const PROMPT_FILE = fileURLToPath(new URL('./controller-prompt.md', import.meta.url));

export interface Fixture {
  readonly root: string;
  readonly dataDir: string;
  readonly project: string;
  readonly piBin: string;
  readonly skillPath: string;
  readonly config: ControllerConfig;
  options(extra?: Partial<ManagerOptions>): ManagerOptions;
}

/** A temp area with the fake Pi, a skill folder, a project folder and a complete controller config. */
export function makeFixture(config: Partial<ControllerConfig> = {}): Fixture {
  const root = makeTempDir();
  const dataDir = join(root, 'data');
  const project = join(root, 'project');
  const skillPath = join(root, 'skill');
  mkdirSync(project, { recursive: true });
  mkdirSync(skillPath, { recursive: true });
  writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: tinysdd\ndescription: test\n---\n');
  const piBin = createFakePi(root);
  const full: ControllerConfig = { piBin, provider: 'test-provider', model: 'test-model', skillPath, ...config };
  return {
    root,
    dataDir,
    project,
    piBin,
    skillPath,
    config: full,
    options: (extra = {}) => ({ dataDir, controller: full, promptFile: PROMPT_FILE, env: { PATH: process.env['PATH'], HOME: root }, ...extra }),
  };
}

const UNTIL_TIMEOUT_MS = 8000;
const UNTIL_POLL_MS = 15;

export async function until(check: () => boolean | Promise<boolean>, timeoutMs = UNTIL_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, UNTIL_POLL_MS));
  }
}

export interface Invocation {
  readonly argv: readonly string[];
  readonly envKeys: readonly string[];
  readonly cwd: string;
  readonly resumed: boolean;
}

/** How the fake Pi was started for this session file. */
export function readInvocation(sessionFile: string): Invocation {
  const parsed: unknown = JSON.parse(readFileSync(invocationFile(sessionFile), 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed['argv']) || !Array.isArray(parsed['envKeys']) || typeof parsed['cwd'] !== 'string') {
    throw new Error('the fake Pi recorded something unexpected');
  }
  const strings = (list: readonly unknown[]): string[] => list.filter((item): item is string => typeof item === 'string');
  return { argv: strings(parsed['argv']), envKeys: strings(parsed['envKeys']), cwd: parsed['cwd'], resumed: parsed['resumed'] === true };
}
