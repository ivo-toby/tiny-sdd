import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HarnessStartOptions } from './harness.js';
import { piArguments } from './pi-args.js';

const BASE: HarnessStartOptions = {
  cwd: '/project',
  sessionFile: '/data/session.jsonl',
  settings: { piBin: 'pi', provider: 'anthropic', model: 'strong', thinking: undefined, skillPath: undefined },
  promptFile: '/ui/reviewer-prompt.md',
  env: {},
};

describe('Pi arguments', () => {
  it('gives the reviewer read-only tools, no skill and none of the extras', () => {
    const args = piArguments({ ...BASE, tools: 'read,grep,find,ls' });
    assert.deepEqual(args, [
      '--mode', 'rpc', '--session', '/data/session.jsonl', '--provider', 'anthropic', '--model', 'strong',
      '--no-extensions', '--no-mcp', '--no-prompt-templates', '--no-skills',
      '--tools', 'read,grep,find,ls', '--no-approve', '--append-system-prompt', '/ui/reviewer-prompt.md',
    ]);
    assert.ok(!args.includes('--skill'));
    for (const tool of ['bash', 'edit', 'write']) {
      assert.ok(!args.join(' ').includes(tool), tool);
    }
  });

  it('passes the thinking level when set, and keeps the controller tools by default', () => {
    const args = piArguments({ ...BASE, settings: { ...BASE.settings, thinking: 'high', skillPath: '/skill' } });
    assert.equal(args[args.indexOf('--thinking') + 1], 'high');
    assert.equal(args[args.indexOf('--skill') + 1], '/skill');
    assert.equal(args[args.indexOf('--tools') + 1], 'read,bash,edit,write,grep,find,ls');
  });

  it('turns MCP on only for the servers named, and allows only their tools', () => {
    const args = piArguments({ ...BASE, tools: 'read,grep', settings: { ...BASE.settings, mcpServers: ['searxng', 'my-docs'] } });
    assert.ok(!args.includes('--no-mcp'));
    // Without this, `--no-extensions` would leave the named servers without any tool.
    assert.equal(args[args.indexOf('--extension') + 1], 'builtin:mcp');
    assert.equal(args[args.indexOf('--tools') + 1], 'read,grep,mcp__searxng__*,mcp__my_docs__*');
    assert.ok(piArguments({ ...BASE, settings: { ...BASE.settings, mcpServers: [] } }).includes('--no-mcp'));
  });
});
