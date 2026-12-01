import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LineSplitter } from './jsonl.js';

describe('LineSplitter', () => {
  it('splits on LF only, so U+2028 and U+2029 stay inside a record', () => {
    const splitter = new LineSplitter(1000);
    const record = JSON.stringify({ text: 'a\u2028b\u2029c' });
    const { lines } = splitter.push(`${record}\n${record}\n`);
    assert.deepEqual(lines, [record, record]);
    assert.deepEqual(JSON.parse(lines[0] ?? ''), { text: 'a\u2028b\u2029c' });
  });

  it('joins a record split across chunks, also in the middle of a multi-byte character', () => {
    const splitter = new LineSplitter(1000);
    const bytes = Buffer.from('{"t":"é€😀"}\n{"t":2}\n', 'utf8');
    const collected: string[] = [];
    for (let at = 0; at < bytes.length; at += 3) {
      collected.push(...splitter.push(bytes.subarray(at, at + 3)).lines);
    }
    assert.deepEqual(collected, ['{"t":"é€😀"}', '{"t":2}']);
  });

  it('accepts CRLF, skips empty lines and returns an unterminated rest from end()', () => {
    const splitter = new LineSplitter(1000);
    assert.deepEqual(splitter.push('{"a":1}\r\n\n{"b":').lines, ['{"a":1}']);
    assert.equal(splitter.end(), '{"b":');
    assert.equal(splitter.end(), undefined);
  });

  it('drops a record over the bound, counts it once, and carries on with the next', () => {
    const splitter = new LineSplitter(10);
    const first = splitter.push('x'.repeat(30));
    assert.deepEqual(first, { lines: [], overflow: 0 });
    const second = splitter.push(`${'y'.repeat(30)}\n{"ok":1}\n`);
    assert.deepEqual(second.lines, ['{"ok":1}']);
    assert.equal(second.overflow, 1);
    assert.equal(splitter.push(`${'z'.repeat(20)}\n`).overflow, 1);
  });
});
