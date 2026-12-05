import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { checkQuery, MAX_SUGGESTIONS, MAX_WALK_DEPTH, suggestFiles, type FileSuggestions } from './file-search.js';

function project(files: readonly string[]): string {
  const root = makeTempDir();
  for (const file of files) {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), 'x\n');
  }
  return root;
}

async function suggest(root: string, query: string, task: string | null): Promise<FileSuggestions> {
  const result = await suggestFiles(root, query, task);
  assert.ok(result.ok, result.ok ? '' : result.error.message);
  return result.value;
}

describe('suggestFiles', () => {
  const files = ['README.md', 'src/a.ts', 'docs/reviews/T-1/round-1.md', 'docs/reviews/T-1/round-2.md', 'docs/reviews/T-1/round-10.md', 'docs/reviews/T-2/round-3.md', 'docs/reviews/notes.md', 'docs/spec.md'];

  it('puts the task reports newest round first, then other reviews, then the rest', async () => {
    const found = await suggest(project(files), '', 'T-1');
    assert.deepEqual(found.files, [
      'docs/reviews/T-1/round-10.md',
      'docs/reviews/T-1/round-2.md',
      'docs/reviews/T-1/round-1.md',
      'docs/reviews/T-2/round-3.md',
      'docs/reviews/notes.md',
      'README.md',
      'docs/spec.md',
      'src/a.ts',
    ]);
    assert.equal(found.latestReport, 'docs/reviews/T-1/round-10.md');
    assert.equal(found.truncated, false);
  });

  it('matches case-insensitively on the whole path and keeps the order', async () => {
    const found = await suggest(project(files), 'ROUND-', 'T-2');
    assert.deepEqual(found.files.slice(0, 2), ['docs/reviews/T-2/round-3.md', 'docs/reviews/T-1/round-1.md']);
    assert.equal(found.files.includes('README.md'), false);
    assert.deepEqual((await suggest(project(files), 'SRC/A', null)).files, ['src/a.ts']);
  });

  it('reports no latest report without a task, for an unknown task and for a task with no rounds', async () => {
    const root = project(files);
    assert.equal((await suggest(root, '', null)).latestReport, null);
    assert.equal((await suggest(root, '', 'T-9')).latestReport, null);
    assert.equal((await suggest(root, '', '../x')).latestReport, null);
    assert.equal((await suggest(project(['docs/reviews/T-1/notes.md']), '', 'T-1')).latestReport, null);
  });

  it('skips .git, node_modules and .tinysdd/runs but not the rest of .tinysdd', async () => {
    const root = project(['.git/config', 'node_modules/x/index.js', 'src/node_modules/y.js', '.tinysdd/runs/r1/events.jsonl', '.tinysdd/tinysdd.config.json', 'keep.txt']);
    assert.deepEqual((await suggest(root, '', null)).files, ['keep.txt', '.tinysdd/tinysdd.config.json']);
  });

  it('does not follow or list symlinks', async () => {
    const outside = project(['secret/passwd.md']);
    const root = project(['docs/reviews/real.md', 'inside.md']);
    symlinkSync(join(outside, 'secret'), join(root, 'escape'));
    symlinkSync(join(outside, 'secret', 'passwd.md'), join(root, 'docs', 'reviews', 'link.md'));
    symlinkSync(join(root, 'inside.md'), join(root, 'alias.md'));
    assert.deepEqual((await suggest(root, '', null)).files, ['docs/reviews/real.md', 'inside.md']);
    assert.deepEqual((await suggest(root, 'passwd', null)).files, []);
  });

  it('lists at most 20 files and says when more match', async () => {
    const many = Array.from({ length: MAX_SUGGESTIONS + 5 }, (_, index) => `src/f${String(index).padStart(2, '0')}.ts`);
    const found = await suggest(project(many), '', null);
    assert.equal(found.files.length, MAX_SUGGESTIONS);
    assert.equal(found.truncated, true);
    assert.equal((await suggest(project(many.slice(0, MAX_SUGGESTIONS)), '', null)).truncated, false);
  });

  it('stops at the depth bound and says so', async () => {
    const deep = `${Array.from({ length: MAX_WALK_DEPTH + 2 }, (_, index) => `d${String(index)}`).join('/')}/far.md`;
    const found = await suggest(project(['near.md', deep]), '', null);
    assert.deepEqual(found.files, ['near.md']);
    assert.equal(found.truncated, true);
  });

  it('refuses a query that names a parent folder, a NUL or is too long', async () => {
    const root = project(files);
    for (const query of ['../etc', 'a/../b', '..\\x', 'a\0b', 'a'.repeat(201)]) {
      const result = await suggestFiles(root, query, null);
      assert.ok(!result.ok && result.error.code === 'INVALID_QUERY', query);
    }
    assert.ok(checkQuery('a..b').ok);
  });

  it('answers with an empty list for a project folder that is gone', async () => {
    assert.deepEqual((await suggest(join(makeTempDir(), 'missing'), '', 'T-1')).files, []);
  });
});
