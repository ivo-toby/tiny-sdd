import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alignRendered, blockQuote, chooseQuote, lineSegments, markdownSegments, MAX_QUOTE, occurrences, sourceRange, type Segment } from './quote-map.js';

const BRIEF = ['# Login', '', 'Users sign in with a **password** and a [one time code](https://example.com/otp).', 'A second line of the same paragraph.', '', '- first item with `code`', '- second item', '', '```json', '{ "a": 1 }', '', '{ "b": 2 }', '```', '', 'Last paragraph.'].join('\n');

/** What the reader selects: `phrase` of the rendered text of the block, given as the text a browser shows (markup stripped). */
function quoteOf(source: string, segment: Segment, rendered: string, phrase: string): string | undefined {
  const map = alignRendered(segment.text, rendered);
  const from = rendered.indexOf(phrase);
  assert.ok(from >= 0, `"${phrase}" is in the rendered text`);
  const range = sourceRange(segment, map, from, from + phrase.length);
  assert.ok(range !== null);
  const choice = chooseQuote(source, range, segment);
  return choice.ok ? choice.quote : undefined;
}

function segmentOf(source: string, needle: string): Segment {
  const found = markdownSegments(source).find((segment) => segment.text.includes(needle));
  assert.ok(found !== undefined);
  return found;
}

describe('markdownSegments', () => {
  it('splits at blank lines, keeps a heading alone and a fenced block whole, with offsets into the file', () => {
    const segments = markdownSegments(BRIEF);
    assert.deepEqual(
      segments.map((segment) => segment.text.split('\n')[0]),
      ['# Login', 'Users sign in with a **password** and a [one time code](https://example.com/otp).', '- first item with `code`', '```json', 'Last paragraph.'],
    );
    for (const segment of segments) {
      assert.equal(BRIEF.slice(segment.start, segment.end), segment.text);
    }
    assert.equal(segments[3]?.text.includes('{ "b": 2 }'), true);
  });

  it('splits a heading from the text that follows it without a blank line, and handles CRLF', () => {
    const segments = markdownSegments('## Why\r\nBecause.\r\n\r\nNext.\r\n');
    assert.deepEqual(segments.map((segment) => segment.text), ['## Why', 'Because.', 'Next.']);
    assert.equal(markdownSegments('').length, 0);
  });

  it('gives a segment for every line in the source view', () => {
    const lines = lineSegments('a\n\nb\n');
    assert.deepEqual(lines.map((line) => [line.start, line.end, line.text]), [[0, 1, 'a'], [2, 2, ''], [3, 4, 'b']]);
  });
});

describe('a selection inside rendered Markdown', () => {
  it('maps a phrase inside a paragraph to the source, and takes the markup it opens', () => {
    const segment = segmentOf(BRIEF, 'Users sign in');
    const rendered = 'Users sign in with a password and a one time code.\nA second line of the same paragraph.';
    assert.equal(quoteOf(BRIEF, segment, rendered, 'sign in with a'), 'sign in with a');
    assert.equal(quoteOf(BRIEF, segment, rendered, 'password'), 'password');
    assert.equal(quoteOf(BRIEF, segment, rendered, 'a password and a one'), 'a **password** and a [one');
    assert.equal(quoteOf(BRIEF, segment, rendered, 'sign in with a password'), 'sign in with a **password**');
    assert.equal(quoteOf(BRIEF, segment, rendered, 'one time code'), 'one time code');
    assert.equal(quoteOf(BRIEF, segment, rendered, 'and a one time code'), 'and a [one time code](https://example.com/otp)');
  });

  it('maps a phrase across a soft line break to the source with its line break', () => {
    const segment = segmentOf(BRIEF, 'Users sign in');
    const rendered = 'Users sign in with a password and a one time code.\nA second line of the same paragraph.';
    assert.equal(quoteOf(BRIEF, segment, rendered, 'code.\nA second'), 'code](https://example.com/otp).\nA second');
  });

  it('maps a list item (the marker is not in the rendered text) and a heading', () => {
    const list = segmentOf(BRIEF, 'first item');
    assert.equal(quoteOf(BRIEF, list, 'first item with codesecond item', 'second item'), 'second item');
    assert.equal(quoteOf(BRIEF, list, 'first item with codesecond item', 'item with code'), 'item with `code`');
    const heading = segmentOf(BRIEF, '# Login');
    assert.equal(quoteOf(BRIEF, heading, 'Login', 'Login'), '# Login'.slice(2));
  });

  it('keeps a code block exact and lets a selection span a blank line inside it', () => {
    const fenced = segmentOf(BRIEF, '```json');
    const rendered = '{ "a": 1 }\n\n{ "b": 2 }';
    assert.equal(quoteOf(BRIEF, fenced, rendered, '"a": 1 }\n\n{ "b"'), '"a": 1 }\n\n{ "b"');
  });

  it('widens a quote that occurs more than once to the line, then the block, and gives up when that is ambiguous too', () => {
    const source = 'Same words here.\n\nSame words here.\nAnd more.\n\nA third.\n\nSame words here.\nAnd more.';
    const first = markdownSegments(source)[0];
    assert.ok(first !== undefined);
    const map = alignRendered(first.text, first.text);
    const range = sourceRange(first, map, 0, 4);
    assert.ok(range !== null);
    assert.deepEqual(chooseQuote(source, range, first), { ok: false, reason: 'ambiguous' });
    const unique = 'Alpha beta.\n\nAlpha gamma.';
    const second = markdownSegments(unique)[1];
    assert.ok(second !== undefined);
    const secondRange = sourceRange(second, alignRendered(second.text, second.text), 0, 5);
    assert.ok(secondRange !== null);
    assert.deepEqual(chooseQuote(unique, secondRange, second), { ok: true, quote: 'Alpha gamma.' });
  });

  it('refuses an empty selection and one that is too long, and finds no source for text that is not in the file', () => {
    const source = 'x'.repeat(MAX_QUOTE + 10);
    const segment = markdownSegments(source)[0];
    assert.ok(segment !== undefined);
    const range = sourceRange(segment, alignRendered(segment.text, segment.text), 0, source.length);
    assert.ok(range !== null);
    assert.deepEqual(chooseQuote(source, range, segment), { ok: false, reason: 'too-long' });
    assert.deepEqual(chooseQuote('  \n', { start: 0, end: 2 }, { start: 0, end: 2, text: '  ' }), { ok: false, reason: 'empty' });
    assert.equal(sourceRange(segment, alignRendered('abc', 'zzz'), 0, 3), null);
  });
});

describe('quotes of blocks and counting', () => {
  it('quotes a whole block, cut at a line end when it is too long, and refuses a block that occurs twice', () => {
    const heading = segmentOf(BRIEF, '# Login');
    assert.deepEqual(blockQuote(BRIEF, heading), { ok: true, quote: '# Login' });
    const long = `${Array.from({ length: 400 }, (_, index) => `line ${String(index)} of text`).join('\n')}\nend`;
    const segment: Segment = { start: 0, end: long.length, text: long };
    const choice = blockQuote(long, segment);
    assert.ok(choice.ok);
    assert.ok(choice.quote.length <= MAX_QUOTE);
    assert.ok(choice.quote.endsWith('text'));
    assert.deepEqual(blockQuote('Same.\n\nSame.', { start: 0, end: 5, text: 'Same.' }), { ok: false, reason: 'ambiguous' });
  });

  it('counts overlapping occurrences, as the daemon would find them ambiguous', () => {
    assert.equal(occurrences('aaaa', 'aa'), 3);
    assert.equal(occurrences('abc', 'd'), 0);
    assert.equal(occurrences('abc', ''), 0);
  });
});
