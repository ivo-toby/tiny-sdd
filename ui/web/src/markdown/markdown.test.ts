import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Block, Inline } from './ast.js';
import { MAX_DEPTH, parseMarkdown } from './blocks.js';
import { parseInline } from './inline.js';
import { safeHref } from './url.js';

function plain(nodes: readonly Inline[]): string {
  return nodes.map((node) => (node.t === 'em' || node.t === 'strong' || node.t === 'link' ? plain(node.c) : leafText(node))).join('');
}

function leafText(node: Inline): string {
  switch (node.t) {
    case 'text':
    case 'code':
      return node.v;
    case 'image':
      return `${node.alt}|${node.src}`;
    case 'br':
      return '\n';
    case 'em':
    case 'strong':
    case 'link':
      return '';
  }
}

function asList(block: Block | undefined): Extract<Block, { t: 'list' }> {
  assert.ok(block?.t === 'list');
  return block;
}

function kinds(blocks: readonly Block[]): string[] {
  return blocks.map((block) => block.t);
}

function links(nodes: readonly Inline[]): string[] {
  return nodes.flatMap((node) => {
    if (node.t === 'link') {
      return [node.href, ...links(node.c)];
    }
    return node.t === 'em' || node.t === 'strong' ? links(node.c) : [];
  });
}

function everyLink(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block) => {
    switch (block.t) {
      case 'heading':
      case 'p':
        return links(block.c);
      case 'quote':
        return everyLink(block.c);
      case 'list':
        return block.items.flatMap(everyLink);
      case 'table':
        return [...block.head, ...block.rows.flat()].flatMap(links);
      case 'code':
      case 'hr':
        return [];
    }
  });
}

describe('blocks', () => {
  it('reads headings, paragraphs, rules and code', () => {
    const blocks = parseMarkdown('# Title\n\nsome text\nmore text\n\n---\n\n```ts\nconst a = 1;\n```\n\n    indented\n');
    assert.deepEqual(kinds(blocks), ['heading', 'p', 'hr', 'code', 'code']);
    assert.equal(blocks[3]?.t === 'code' && blocks[3].lang, 'ts');
    assert.equal(blocks[3]?.t === 'code' && blocks[3].text, 'const a = 1;');
    assert.equal(blocks[4]?.t === 'code' && blocks[4].text, 'indented');
  });

  it('reads setext headings and closing hashes', () => {
    const blocks = parseMarkdown('Title\n=====\n\n## Sub ##\n');
    assert.deepEqual(blocks.map((block) => (block.t === 'heading' ? block.level : 0)), [1, 2]);
    assert.equal(blocks[1]?.t === 'heading' && plain(blocks[1].c), 'Sub');
  });

  it('nests lists and tells tight from loose', () => {
    const blocks = parseMarkdown('- one\n  - inner a\n  - inner b\n- two\n\n1. first\n2. second\n');
    const bullets = asList(blocks[0]);
    const ordered = asList(blocks[1]);
    assert.equal(bullets.items.length, 2);
    assert.equal(bullets.tight, true);
    assert.deepEqual(kinds(bullets.items[0] ?? []), ['p', 'list']);
    assert.equal(ordered.ordered, true);
    assert.equal(asList(parseMarkdown('- a\n\n- b\n')[0]).tight, false);
  });

  it('reads a table with alignment and escaped pipes', () => {
    const [table] = parseMarkdown('| a | b | c |\n|:--|:-:|--:|\n| 1 | x \\| y | 3 |\n| 4 | 5 |\n');
    assert.equal(table?.t, 'table');
    assert.deepEqual(table.align, ['left', 'center', 'right']);
    assert.equal(plain(table.rows[0]?.[1] ?? []), 'x | y');
    assert.equal(table.rows[1]?.length, 3);
  });

  it('keeps block quotes with lazy lines', () => {
    const [quote] = parseMarkdown('> a\nlazy\n> - item\n');
    assert.equal(quote?.t === 'quote' && kinds(quote.c).join(), 'p,list');
  });

  it('shows raw HTML as text', () => {
    const [block] = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    assert.equal(block?.t === 'p' && plain(block.c), '<script>alert(1)</script>');
  });

  it('ends an unclosed fence at the end of the text', () => {
    const [block] = parseMarkdown('```\nno end\n- not a list\n');
    assert.equal(block?.t === 'code' && block.text, 'no end\n- not a list');
  });

  it('stops nesting at a fixed depth', () => {
    const deep = `${'> '.repeat(500)}x`;
    let depth = 0;
    let node: Block | undefined = parseMarkdown(deep)[0];
    while (node?.t === 'quote') {
      depth += 1;
      node = node.c[0];
    }
    assert.equal(depth, MAX_DEPTH);
    const list = Array.from({ length: 300 }, (_, level) => `${'  '.repeat(level)}- x`).join('\n');
    assert.ok(parseMarkdown(list).length >= 1);
  });
});

describe('inline', () => {
  it('reads emphasis, strong and code', () => {
    const nodes = parseInline('a *b* **c** `d` ***e***');
    assert.deepEqual(nodes.map((node) => node.t), ['text', 'em', 'text', 'strong', 'text', 'code', 'text', 'em']);
    assert.equal(plain(nodes), 'a b c d e');
  });

  it('leaves intraword underscores and lone stars alone', () => {
    assert.equal(plain(parseInline('snake_case_name and 2 * 3 * 4')), 'snake_case_name and 2 * 3 * 4');
    assert.deepEqual(parseInline('snake_case_name').map((node) => node.t), ['text']);
  });

  it('makes hard and soft breaks', () => {
    assert.deepEqual(parseInline('a  \nb\nc\\\nd').map((node) => node.t), ['text', 'br', 'text', 'br', 'text']);
    assert.equal(plain(parseInline('a\nb')), 'a\nb');
  });

  it('escapes punctuation', () => {
    assert.equal(plain(parseInline('\\*not\\* \\[x\\]')), '*not* [x]');
  });

  it('links only http, https and relative targets', () => {
    const safe = parseInline('[a](https://x.test/p) [b](docs/a.md#top) [c](HTTP://X.test) [d](/abs)');
    assert.deepEqual(links(safe), ['https://x.test/p', 'docs/a.md#top', 'HTTP://X.test', '/abs']);
    const hostile = ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<b>', 'vbscript:x', '//evil.test/x', 'file:///etc/passwd', 'mailto:a@b.c', '\\\\evil\\share'];
    for (const target of hostile) {
      const nodes = parseInline(`[x](<${target}>) [y](${target.replaceAll(' ', '')})`);
      assert.deepEqual(links(nodes), [], target);
      assert.match(plain(nodes), /x/u);
    }
  });

  it('shows an image as alt text and path and never as a link', () => {
    const nodes = parseInline('![diagram](img/a.png) ![x](https://x.test/p.png)');
    assert.deepEqual(nodes.flatMap((node) => (node.t === 'image' ? [[node.alt, node.src]] : [])), [['diagram', 'img/a.png'], ['x', 'https://x.test/p.png']]);
    assert.deepEqual(links(nodes), []);
  });

  it('links bare http(s) addresses and angle autolinks', () => {
    assert.deepEqual(links(parseInline('see https://x.test/a, and <https://y.test> or javascript:alert(1)')), ['https://x.test/a', 'https://y.test']);
  });

  it('does not nest links', () => {
    assert.equal(links(parseInline('[a [b](https://x.test) c](rel/y)')).length, 1);
  });

  it('never closes a link around emphasis that crosses it', () => {
    assert.equal(plain(parseInline('*a [b* c](https://x.test)')), 'a b c');
  });
});

describe('links in every block', () => {
  it('only keeps safe ones in lists, quotes, tables and headings', () => {
    const text = '# [h](javascript:a)\n\n- [l](data:x)\n- [ok](https://x.test)\n\n> [q](vbscript:x)\n\n| [t](javascript:b) |\n|---|\n| [c](rel/path) |\n';
    assert.deepEqual(everyLink(parseMarkdown(text)), ['https://x.test', 'rel/path']);
  });
});

describe('safeHref', () => {
  it('returns the cleaned address or null', () => {
    assert.equal(safeHref('a/b.md'), 'a/b.md');
    assert.equal(safeHref('a:b'), null);
    assert.equal(safeHref(''), null);
    assert.equal(safeHref('?x=a:b'), '?x=a:b');
  });
});

function seconds(run: () => unknown): number {
  const start = process.hrtime.bigint();
  run();
  return Number(process.hrtime.bigint() - start) / 1e9;
}

/** Linear work: four times the input takes far less than sixteen times as long (quadratic) as a loose bound. */
function assertLinear(make: (size: number) => string): void {
  const small = make(30_000);
  const large = make(120_000);
  parseMarkdown(small);
  const t1 = Math.max(seconds(() => parseMarkdown(small)), 0.002);
  const t2 = seconds(() => parseMarkdown(large));
  assert.ok(t2 < t1 * 10 + 0.3, `4x input took ${String(t2 / t1)}x`);
  assert.ok(t2 < 3, `${String(t2)} s`);
}

describe('hostile input stays linear', () => {
  const cases: Readonly<Record<string, (size: number) => string>> = {
    'alternating emphasis openers': (size) => '*a **a '.repeat(size / 7),
    'underscores and stars': (size) => '_*a*_*_a_*'.repeat(size / 10),
    'many closers': (size) => 'a* '.repeat(size / 3),
    'unmatched backtick runs of rising length': (size) => Array.from({ length: Math.sqrt(size) }, (_, n) => '`'.repeat(n + 1) + ' ').join(''),
    'unmatched backticks': (size) => '` '.repeat(size / 2),
    'open brackets': (size) => '['.repeat(size),
    'brackets with open destinations': (size) => '[a](b '.repeat(size / 6),
    'open angle brackets': (size) => '<'.repeat(size),
    'unterminated titles': (size) => '[a](b "'.repeat(size / 7),
    'image openers': (size) => '![['.repeat(size / 3),
    'bare address starts': (size) => 'https://'.repeat(size / 8),
    'one very long line': (size) => 'word '.repeat(size / 5),
    'long line of spaces then text': (size) => `${' '.repeat(size)}x`,
    'heading with many hashes and spaces': (size) => `# ${' #'.repeat(size / 2)} x`,
    'table without end': (size) => `| a | b |\n|---|---|\n${'| 1 | 2 |\n'.repeat(size / 10)}`,
    'unclosed fences': (size) => '```\n~~~\n'.repeat(size / 8),
    'many list markers': (size) => '- '.repeat(size / 2),
    'nested quotes and lists': (size) => '> - '.repeat(size / 4),
    'ordered markers': (size) => '1. '.repeat(size / 3),
    'hard breaks': (size) => 'a  \n'.repeat(size / 4),
    'tilde and pipe soup': (size) => '|~|\\|'.repeat(size / 5),
  };
  for (const [name, make] of Object.entries(cases)) {
    it(name, () => {
      assertLinear(make);
    });
  }
});
