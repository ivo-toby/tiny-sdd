import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { splitCommandLine } from './command-line.js';

describe('splitCommandLine', () => {
  it('splits on white space', () => {
    const words = splitCommandLine('  npx  -y   mcp-searxng@2.11.0 ');
    assert.ok(words.ok);
    assert.deepEqual(words.value, ['npx', '-y', 'mcp-searxng@2.11.0']);
  });

  it('keeps a quoted part as one word, also an empty one', () => {
    const words = splitCommandLine(`uvx tool --path "/a b/c" --name 'x y' ""`);
    assert.ok(words.ok);
    assert.deepEqual(words.value, ['uvx', 'tool', '--path', '/a b/c', '--name', 'x y', '']);
  });

  it('refuses a quote that is never closed', () => {
    const words = splitCommandLine('npx "oops');
    assert.ok(!words.ok);
    assert.equal(words.error.code, 'MCP_INVALID');
  });

  it('gives no words for an empty line', () => {
    const words = splitCommandLine('   ');
    assert.ok(words.ok);
    assert.deepEqual(words.value, []);
  });
});
