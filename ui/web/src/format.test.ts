import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstLine, formatElapsed, formatSpan, formatTokens, plural, shellQuote } from './format.js';
import { at, metrics, view } from './test-fixtures.js';
import { usageRows } from './usage.js';

describe('formatElapsed', () => {
  it('writes seconds, minutes, hours and days', () => {
    assert.equal(formatElapsed(0), '0s');
    assert.equal(formatElapsed(42_900), '42s');
    assert.equal(formatElapsed(185_000), '3m 05s');
    assert.equal(formatElapsed(3_720_000), '1h 02m');
    assert.equal(formatElapsed(183_600_000), '2d 3h');
  });

  it('never goes negative when the clocks differ', () => {
    assert.equal(formatElapsed(-5000), '0s');
  });
});

describe('formatSpan', () => {
  it('measures between two timestamps and rejects a bad one', () => {
    assert.equal(formatSpan('2026-12-01T10:00:00Z', '2026-12-01T10:03:05Z'), '3m 05s');
    assert.equal(formatSpan('nope', '2026-12-01T10:03:05Z'), undefined);
  });
});

describe('formatTokens', () => {
  it('groups digits and shows zero as zero', () => {
    assert.deepEqual(formatTokens(1234567), { text: '1,234,567', unknown: false, known: null });
    assert.equal(formatTokens(0).text, '0');
    assert.equal(formatTokens(0).unknown, false);
  });

  it('shows UNKNOWN as unknown, never as zero, with what is known', () => {
    assert.deepEqual(formatTokens('UNKNOWN'), { text: 'unknown', unknown: true, known: null });
    assert.deepEqual(formatTokens('UNKNOWN', 0), { text: 'unknown', unknown: true, known: null });
    assert.deepEqual(formatTokens('UNKNOWN', 1200), { text: 'unknown', unknown: true, known: 'at least 1,200' });
  });
});

describe('usageRows', () => {
  it('has a row for the strong model and one for the workers per feature, with unknown kept', () => {
    const v = view({
      usage: { b: { frontier: metrics('UNKNOWN', 'UNKNOWN', 'UNKNOWN'), local: metrics(10, 20, 30) }, a: { frontier: metrics(1, 2, 3), local: metrics('UNKNOWN', 5, 'UNKNOWN', { input: 7 }) } },
      features: { a: { accepted: true, stale: false, eligible: true } },
    });
    const rows = usageRows(v);
    assert.deepEqual(rows.map((row) => `${row.feature}/${row.source}`), ['a/strong model', 'a/workers', 'b/strong model', 'b/workers']);
    assert.equal(at(rows, 1).input.text, 'unknown');
    assert.equal(at(rows, 1).input.known, 'at least 7');
    assert.equal(at(rows, 1).output.text, '5');
    assert.equal(at(rows, 1).total.unknown, true);
    assert.equal(at(rows, 0).accepted, true);
    assert.equal(at(rows, 2).accepted, null);
    assert.equal(at(rows, 3).total.text, '30');
  });
});

describe('shellQuote', () => {
  it('leaves plain words alone and quotes the rest', () => {
    assert.equal(shellQuote('/work/demo-1/x.y'), '/work/demo-1/x.y');
    assert.equal(shellQuote('my dir'), "'my dir'");
    assert.equal(shellQuote("it's"), "'it'\\''s'");
    assert.equal(shellQuote('$(rm -rf)'), "'$(rm -rf)'");
    assert.equal(shellQuote(''), "''");
  });
});

describe('small helpers', () => {
  it('takes the first non-empty line', () => {
    assert.equal(firstLine('\n\n  # Title  \nbody'), '# Title');
    assert.equal(firstLine(''), '');
  });

  it('pluralises', () => {
    assert.equal(plural(1, 'task'), '1 task');
    assert.equal(plural(3, 'task'), '3 tasks');
    assert.equal(plural(0, 'entry', 'entries'), '0 entries');
  });
});
