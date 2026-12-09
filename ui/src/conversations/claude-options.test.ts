import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { until } from './test-support.js';
import { makeClaudeRig, type ClaudeRig } from './claude-test-support.js';
import { REVIEWER_TOOLS } from '../review/reviewer.js';

const rigs: ClaudeRig[] = [];
const list = (names: readonly string[] | undefined): readonly string[] => names ?? [];
const ASK = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' };
const WRITER = 'read,grep,find,ls,write,edit';

async function startedOptions(extra?: Parameters<ClaudeRig['options']>[1], tools?: string, env?: Record<string, string>): Promise<{ rig: ClaudeRig; options: NonNullable<ClaudeRig['fake']['calls'][number]>['options'] }> {
  const rig = makeClaudeRig();
  rigs.push(rig);
  const harness = rig.make(rig.options('o', extra, tools, env));
  const result = await harness.start();
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  const call = rig.fake.calls[0];
  assert.ok(call !== undefined);
  return { rig, options: call.options };
}

afterEach(async () => {
  for (const rig of rigs.splice(0)) {
    await Promise.all(rig.open.map((harness) => harness.stop()));
  }
});

describe('what limits a Claude agent', () => {
  it('gives the controller exactly its tools, its project, its prompt, its skill and no settings of the machine', async () => {
    const { rig, options } = await startedOptions({ thinking: 'high' });
    assert.deepEqual(options.tools, ['Read', 'Bash', 'Edit', 'Write', 'Grep', 'Glob']);
    assert.deepEqual(options.allowedTools, ['Read', 'Bash', 'Edit', 'Write', 'Grep', 'Glob', 'Skill']);
    assert.equal(options.cwd, rig.project);
    assert.equal(options.model, 'opus');
    assert.equal(options.effort, 'high');
    assert.equal(options.permissionMode, 'dontAsk');
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.strictMcpConfig, true);
    assert.deepEqual(options.mcpServers, {});
    assert.ok(typeof options.systemPrompt === 'object' && 'append' in options.systemPrompt && (options.systemPrompt.append ?? '').length > 0);
    assert.deepEqual(options.env, { PATH: '/bin', HOME: rig.root, CLAUDE_AGENT_SDK_CLIENT_APP: 'tiny-sdd-ui' });
    assert.ok(list(options.disallowedTools).includes('WebFetch') && list(options.disallowedTools).includes('Agent') && list(options.disallowedTools).includes('NotebookEdit'));
    assert.equal(list(options.disallowedTools).includes('Bash'), false);
  });

  it('offers the skill as a plugin that exists while the agent runs and is gone after it', async () => {
    const { rig, options } = await startedOptions();
    const plugin = options.plugins?.[0];
    assert.ok(plugin?.type === 'local');
    assert.deepEqual(options.skills, ['tinysdd-ui:skill']);
    assert.ok(lstatSync(join(plugin.path, 'skills', 'skill')).isSymbolicLink());
    assert.ok(existsSync(join(plugin.path, 'skills', 'skill', 'SKILL.md')));
    await Promise.all(rig.open.map((harness) => harness.stop()));
    assert.equal(existsSync(plugin.path), false);
  });

  it('keeps a reviewer from writing or running anything', async () => {
    const { options } = await startedOptions({}, REVIEWER_TOOLS);
    assert.deepEqual(options.tools, ['Read', 'Grep', 'Glob']);
    for (const name of ['Write', 'Edit', 'Bash', 'NotebookEdit']) {
      assert.equal(list(options.allowedTools).includes(name), false, name);
      assert.ok(list(options.disallowedTools).includes(name), name);
    }
    const denied = await options.canUseTool?.('Write', {}, ASK);
    assert.equal(denied?.behavior, 'deny');
    const allowed = await options.canUseTool?.('Read', {}, ASK);
    assert.equal(allowed?.behavior, 'allow');
  });

  it('lets a writer write and edit but not run commands', async () => {
    const { options } = await startedOptions({}, WRITER);
    assert.deepEqual(options.tools, ['Read', 'Grep', 'Glob', 'Write', 'Edit']);
    assert.ok(list(options.disallowedTools).includes('Bash'));
  });

  it('turns thinking off or sets its effort', async () => {
    assert.deepEqual((await startedOptions({ thinking: 'off' })).options.thinking, { type: 'disabled' });
    assert.equal((await startedOptions({ thinking: 'minimal' })).options.effort, 'low');
    const none = (await startedOptions()).options;
    assert.equal(none.effort, undefined);
    assert.equal(none.thinking, undefined);
  });

  it('refuses a tool it does not know instead of ignoring it', async () => {
    const rig = makeClaudeRig();
    rigs.push(rig);
    const result = await rig.make(rig.options('u', {}, 'read,teleport')).start();
    assert.ok(!result.ok && result.error.message.includes('teleport'));
    assert.equal(rig.fake.calls.length, 0);
  });

  it('hands over the servers Pi\'s mcp.json names, and skips a disabled or missing one with a note', async () => {
    const { rig, options } = await mcpOptions();
    assert.deepEqual(options.mcpServers, {
      'web-search': { type: 'stdio', command: 'npx', args: ['-y', 'search'], env: { SEARCH_KEY: 'sk-secret-value' } },
      remote: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer hush-hush-token' } },
    });
    assert.ok(list(options.allowedTools).includes('mcp__web-search'));
    assert.ok(list(options.allowedTools).includes('mcp__remote'));
    assert.equal(list(options.allowedTools).includes('mcp__off'), false);
    const allowed = await options.canUseTool?.('mcp__web-search__query', {}, ASK);
    assert.equal(allowed?.behavior, 'allow');
    const notes = rig.events.filter((event) => event.type === 'notice').map((event) => event.message).join('\n');
    assert.match(notes, /"off"/u);
    assert.match(notes, /"absent"/u);
  });

  it('never puts the values of env or headers into an event', async () => {
    const { rig } = await mcpOptions();
    const harness = rig.open[0];
    assert.ok(harness !== undefined);
    await harness.send('use a tool', 'prompt');
    await until(() => rig.events.some((event) => event.type === 'turn_settled'));
    assert.doesNotMatch(JSON.stringify(rig.events), /sk-secret-value|hush-hush-token/u);
  });
});

async function mcpOptions(): Promise<{ rig: ClaudeRig; options: NonNullable<ClaudeRig['fake']['calls'][number]>['options'] }> {
  const rig = makeClaudeRig();
  rigs.push(rig);
  const agentDir = join(rig.root, 'pi-agent');
  mkdirSync(agentDir);
  const servers = { 'web-search': { command: 'npx', args: ['-y', 'search'], env: { SEARCH_KEY: 'sk-secret-value' } }, remote: { url: 'https://example.test/mcp', headers: { Authorization: 'Bearer hush-hush-token' } }, off: { command: 'x', enabled: false } };
  writeFileSync(join(agentDir, 'mcp.json'), JSON.stringify({ mcpServers: servers }));
  const harness = rig.make(rig.options('m', { mcpServers: ['web-search', 'remote', 'off', 'absent'] }, undefined, { PI_CODING_AGENT_DIR: agentDir }));
  assert.ok((await harness.start()).ok);
  const call = rig.fake.calls[0];
  assert.ok(call !== undefined);
  return { rig, options: call.options };
}
