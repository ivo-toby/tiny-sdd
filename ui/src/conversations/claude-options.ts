import type { McpServerConfig, Options } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeServer } from '../mcp/claude-servers.js';
import { claudeServerName, type ToolPlan } from './claude-tools.js';
import type { HarnessStartOptions } from './harness.js';

export interface OptionParts {
  readonly start: HarnessStartOptions;
  readonly plan: ToolPlan;
  /** The text of the role's prompt file, appended to the system prompt. */
  readonly prompt: string;
  readonly servers: Readonly<Record<string, ClaudeServer>>;
  readonly skill: { readonly path: string; readonly name: string } | undefined;
  /** The id of the session to resume, when there is one. */
  readonly resume: string | undefined;
  readonly stderr: (text: string) => void;
}

function sdkServer(server: ClaudeServer): McpServerConfig {
  return server.type === 'stdio' ? { type: 'stdio', command: server.command, args: [...server.args], env: { ...server.env } } : { type: 'http', url: server.url, headers: { ...server.headers } };
}

const EFFORT: Readonly<Record<string, 'low' | 'medium' | 'high' | 'xhigh' | 'max'>> = { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' };

/** Pi's thinking level as the SDK's: `off` turns thinking off, the others set the effort (`minimal` is `low`). */
function thinkingOptions(level: string | undefined): Pick<Options, 'thinking' | 'effort'> {
  if (level === undefined) {
    return {};
  }
  const effort = EFFORT[level];
  return effort === undefined ? { thinking: { type: 'disabled' } } : { effort };
}

/**
 * Everything that limits the agent: only the tools of the plan run (`tools`, `allowedTools`), every other built-in tool is refused
 * (`disallowedTools`), and a call that would need a permission is denied (`dontAsk`, and `canUseTool` as a second wall) because
 * nobody is there to answer a prompt. Neither the user's nor the project's Claude settings, hooks or CLAUDE.md are read.
 */
export function buildClaudeOptions(parts: OptionParts): Options {
  const { start, plan } = parts;
  const { settings } = start;
  const mcpServers = Object.fromEntries(Object.entries(parts.servers).map(([name, server]) => [claudeServerName(name), sdkServer(server)]));
  const allowed = new Set(plan.allowed);
  return {
    cwd: start.cwd,
    model: settings.model,
    ...thinkingOptions(settings.thinking),
    env: { ...start.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'tiny-sdd-ui' },
    systemPrompt: { type: 'preset', preset: 'claude_code', append: parts.prompt },
    settingSources: [],
    tools: [...plan.tools],
    allowedTools: [...plan.allowed],
    disallowedTools: [...plan.disallowed],
    permissionMode: 'dontAsk',
    canUseTool: (toolName) => Promise.resolve(allowed.has(toolName) || [...allowed].some((name) => toolName.startsWith(`${name}__`)) ? { behavior: 'allow' } : { behavior: 'deny', message: `The tool ${toolName} is not available to this agent.` }),
    mcpServers,
    strictMcpConfig: true,
    includePartialMessages: true,
    ...(parts.skill === undefined ? { skills: [] } : { skills: [parts.skill.name], plugins: [{ type: 'local', path: parts.skill.path }] }),
    ...(parts.resume === undefined ? {} : { resume: parts.resume }),
    stderr: parts.stderr,
  };
}
