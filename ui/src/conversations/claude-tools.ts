import { fail, ok, type Result } from '../result.js';

/** Pi's tool names and the Claude Code tools that do the same. `ls` is a listing of files, which `Glob` gives; Claude Code has no separate tool for it. */
const TOOL_MAP: Readonly<Record<string, string>> = {
  read: 'Read',
  bash: 'Bash',
  edit: 'Edit',
  write: 'Write',
  grep: 'Grep',
  find: 'Glob',
  ls: 'Glob',
};

/** Built-in tools of Claude Code that a role never gets unless it maps from its own list; each one is named in `disallowedTools` too. */
const BUILT_IN = ['Bash', 'BashOutput', 'KillShell', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'LS', 'Agent', 'Task', 'TaskOutput', 'TaskStop', 'WebFetch', 'WebSearch', 'TodoWrite', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Monitor', 'Workflow', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'RemoteTrigger'];

/** The name the SDK gives a server's tools: `mcp__<server>__<tool>`, with every character other than letters, digits, `_` and `-` of the server replaced by `_`. */
export function claudeServerName(server: string): string {
  return server.replaceAll(/[^A-Za-z0-9_-]/gu, '_');
}

export interface ToolPlan {
  /** The base set of built-in tools. */
  readonly tools: readonly string[];
  /** What runs without a prompt: the built-in tools above and every tool of the named servers. */
  readonly allowed: readonly string[];
  /** Every other built-in tool, refused outright. */
  readonly disallowed: readonly string[];
}

/** Pi's `--tools` list (comma separated) as the SDK's tool options. An unknown name is refused instead of ignored. */
export function planTools(list: string, servers: readonly string[], skill: boolean): Result<ToolPlan> {
  const names = list.split(',').map((name) => name.trim()).filter((name) => name !== '');
  const tools: string[] = [];
  for (const name of names) {
    const mapped = TOOL_MAP[name];
    if (mapped === undefined) {
      return fail('CONTROLLER_START_FAILED', `The tool "${name}" is not known to the Claude agent (known: ${Object.keys(TOOL_MAP).join(', ')}).`);
    }
    if (!tools.includes(mapped)) {
      tools.push(mapped);
    }
  }
  const allowed = [...tools, ...servers.map((server) => `mcp__${claudeServerName(server)}`), ...(skill ? ['Skill'] : [])];
  return ok({ tools, allowed, disallowed: BUILT_IN.filter((name) => !tools.includes(name)) });
}

/** The name a tool has on the page: Pi's, so one conversation looks the same whichever agent runs it. */
export function pageToolName(name: string): string {
  switch (name) {
    case 'Read':
      return 'read';
    case 'Bash':
      return 'bash';
    case 'Edit':
      return 'edit';
    case 'Write':
      return 'write';
    case 'Grep':
      return 'grep';
    case 'Glob':
      return 'find';
    default:
      return name === '' ? 'tool' : name;
  }
}
