import { readFileSync } from 'node:fs';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { claudeServers } from '../mcp/claude-servers.js';
import { mcpFilePath } from '../mcp/config-file.js';
import { piAgentDir } from '../projects/pi-models.js';
import { describeError, fail, ok, type Result } from '../result.js';
import { buildClaudeOptions } from './claude-options.js';
import { makeSkillPlugin, type SkillPlugin } from './claude-skill.js';
import { planTools } from './claude-tools.js';
import { CONTROLLER_TOOLS } from './pi-args.js';
import type { HarnessStartOptions } from './harness.js';

export interface PreparedClaude {
  readonly options: Options;
  /** Notes for the transcript: what the agent was not given although the settings name it. */
  readonly notices: readonly string[];
  /** Removes what `prepare` made (the temporary skill plugin). */
  readonly cleanup: () => void;
}

/** Reads the prompt file, the MCP servers and the skill, and builds the SDK's options from them. */
export function prepareClaude(start: HarnessStartOptions, resume: string | undefined, stderr: (text: string) => void): Result<PreparedClaude> {
  const { settings } = start;
  const names = settings.mcpServers ?? [];
  const found = names.length === 0 ? { servers: {}, unusable: [] } : claudeServers(mcpFilePath(piAgentDir(start.env)), names);
  const plan = planTools(start.tools ?? CONTROLLER_TOOLS, Object.keys(found.servers), settings.skillPath !== undefined);
  if (!plan.ok) {
    return plan;
  }
  let prompt: string;
  try {
    prompt = readFileSync(start.promptFile, 'utf8');
  } catch (error) {
    return fail('CONTROLLER_START_FAILED', `The prompt file ${start.promptFile} cannot be read: ${describeError(error)}`);
  }
  let plugin: SkillPlugin | undefined;
  try {
    plugin = settings.skillPath === undefined ? undefined : makeSkillPlugin(settings.skillPath);
  } catch (error) {
    return fail('CONTROLLER_START_FAILED', `The skill ${settings.skillPath ?? ''} cannot be offered to the agent: ${describeError(error)}`);
  }
  const options = buildClaudeOptions({ start, plan: plan.value, prompt, servers: found.servers, skill: plugin === undefined ? undefined : { path: plugin.path, name: plugin.skill }, resume, stderr });
  const notices = found.unusable.map((name) => `The MCP server "${name}" is named in the settings but Pi's mcp.json has no enabled server of that name, so the agent does not have it.`);
  return ok({ options, notices, cleanup: () => { plugin?.remove(); } });
}
