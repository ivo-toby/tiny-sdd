import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationEvent } from '../api/conversation-contract.js';
import { makeTempDir } from '../testing.js';
import { createClaudeHarnessFactory, type ClaudeControllerHarness } from './claude-harness.js';
import { createFakeClaude, type FakeClaude } from './fake-claude.js';
import type { ExitInfo, HarnessStartOptions } from './harness.js';
import { PROMPT_FILE } from './test-support.js';
import { controllerEnv, resolveController, type ControllerConfig } from './settings.js';

export interface ClaudeRig {
  readonly root: string;
  readonly project: string;
  readonly skillPath: string;
  readonly fake: FakeClaude;
  readonly events: ConversationEvent[];
  readonly exits: ExitInfo[];
  readonly open: ClaudeControllerHarness[];
  /** Start options for a role; `name` makes the session file. */
  options(name: string, extra?: Partial<ControllerConfig>, tools?: string, env?: Record<string, string>): HarnessStartOptions;
  make(start: HarnessStartOptions): ClaudeControllerHarness;
}

/** A temp area, a fake SDK and the helpers that start a Claude harness against it. */
export function makeClaudeRig(): ClaudeRig {
  const root = makeTempDir();
  const project = join(root, 'project');
  const skillPath = join(root, 'skill');
  mkdirSync(project, { recursive: true });
  mkdirSync(skillPath, { recursive: true });
  writeFileSync(join(skillPath, 'SKILL.md'), '---\nname: tinysdd\ndescription: test\n---\n');
  const fake = createFakeClaude();
  const events: ConversationEvent[] = [];
  const exits: ExitInfo[] = [];
  const open: ClaudeControllerHarness[] = [];
  const factory = createClaudeHarnessFactory({ loadSdk: () => Promise.resolve(fake) });
  return {
    root,
    project,
    skillPath,
    fake,
    events,
    exits,
    open,
    options(name, extra = {}, tools, env = {}) {
      const settings = resolveController({ agent: 'claude', model: 'opus', skillPath, ...extra }, undefined);
      if (!settings.ok) {
        throw new Error(settings.error.message);
      }
      return { cwd: project, sessionFile: join(root, `${name}.jsonl`), settings: settings.value, promptFile: PROMPT_FILE, ...(tools === undefined ? {} : { tools }), env: controllerEnv({ PATH: '/bin', HOME: root, ...env }, settings.value.envPassthrough) };
    },
    make(start) {
      const harness = factory(start, { onEvent: (event) => events.push(event), onExit: (info) => exits.push(info) });
      open.push(harness);
      return harness;
    },
  };
}
