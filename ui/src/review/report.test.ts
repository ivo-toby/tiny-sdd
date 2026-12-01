import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import type { ParsedReview } from './findings.js';
import { renderReport, reportPath, writeReport } from './report.js';

const parsed: ParsedReview = {
  verdict: 'findings',
  summary: 'Two problems.',
  prose: 'I read src/a.ts.',
  findings: [
    { id: 'F1', severity: 'P1', file: 'src/a.ts', line: 3, title: 'Off by one', wrong: 'skips', expected: 'visits all', why: 'brief' },
    { id: 'F2', severity: 'P4', file: null, line: null, title: 'Naming', wrong: 'odd name', expected: 'clearer name', why: 'style' },
  ],
};

function project(): string {
  const root = makeTempDir();
  mkdirSync(join(root, 'repo'));
  return join(root, 'repo');
}

const at = (taskId: string, round: number, replace = false): { taskId: string; round: number; replace: boolean } => ({ taskId, round, replace });

function code(result: { readonly ok: boolean; readonly error?: { readonly code: string } }): string {
  return result.ok || result.error === undefined ? 'accepted' : result.error.code;
}

describe('reportPath', () => {
  it('is docs/reviews/<task>/round-<n>.md', () => {
    const path = reportPath('task-1', 2);
    assert.equal(path.ok && path.value, 'docs/reviews/task-1/round-2.md');
  });

  it('refuses a task id that is not a plain folder name', () => {
    for (const id of ['', '../x', 'a/b', 'a\\b', '.hidden', '-x', 'a..b', 'x'.repeat(101), 'a b', 'a\u0000b']) {
      assert.equal(code(reportPath(id, 1)), 'REVIEW_REPORT_PATH', JSON.stringify(id));
    }
  });
});

describe('renderReport', () => {
  const text = renderReport({ taskId: 't', round: 1, runId: 'worker-1', reviewer: 'p/m', threshold: 'P2', reviewedAt: '2026-12-01T10:00:00.000Z', parsed });

  it('puts what must be fixed before what is only reported', () => {
    assert.ok(text.indexOf('## Findings to fix') < text.indexOf('## Reported, not required'));
    assert.match(text, /\[P1\] Off by one/u);
    assert.match(text, /Where: src\/a\.ts:3/u);
    assert.match(text, /Where: the change as a whole/u);
    assert.match(text, /Threshold: P2/u);
    assert.match(text, /I read src\/a\.ts\./u);
  });

  it('omits the sections it has nothing for', () => {
    const clean = renderReport({ taskId: 't', round: 2, runId: 'worker-2', reviewer: 'p/m', threshold: 'P2', reviewedAt: 'x', parsed: { verdict: 'clean', summary: 'Fine.', prose: '', findings: [] } });
    assert.doesNotMatch(clean, /Findings to fix|Reported, not required|Reviewer notes/u);
    assert.match(clean, /Findings: none/u);
  });
});

describe('writeReport', () => {
  it('creates the folders and writes a readable file atomically', () => {
    const repo = project();
    const written = writeReport(repo, at('t1', 1), 'hello');
    assert.equal(written.ok && written.value, 'docs/reviews/t1/round-1.md');
    const file = join(repo, 'docs/reviews/t1/round-1.md');
    assert.equal(readFileSync(file, 'utf8'), 'hello');
    assert.equal(statSync(file).mode & 0o777, 0o644);
    assert.deepEqual(readdirSync(join(repo, 'docs/reviews/t1')), ['round-1.md']);
  });

  it('never replaces a recorded report, but may replace an unrecorded one', () => {
    const repo = project();
    writeReport(repo, at('t1', 1), 'one');
    assert.equal(code(writeReport(repo, at('t1', 1), 'two')), 'REVIEW_REPORT_PATH');
    assert.equal(readFileSync(join(repo, 'docs/reviews/t1/round-1.md'), 'utf8'), 'one');
    assert.equal(writeReport(repo, at('t1', 1, true), 'three').ok, true);
    assert.equal(readFileSync(join(repo, 'docs/reviews/t1/round-1.md'), 'utf8'), 'three');
  });

  it('refuses a symbolic link as docs, docs/reviews or the task folder, and writes nothing through it', () => {
    for (const depth of [['docs'], ['docs', 'reviews'], ['docs', 'reviews', 't1']]) {
      const repo = project();
      const outside = join(makeTempDir(), 'outside');
      mkdirSync(outside);
      let parent = repo;
      for (const part of depth.slice(0, -1)) {
        parent = join(parent, part);
        mkdirSync(parent);
      }
      symlinkSync(outside, join(parent, depth.at(-1) ?? ''));
      assert.equal(code(writeReport(repo, at('t1', 1), 'x')), 'REVIEW_REPORT_PATH', depth.join('/'));
      assert.deepEqual(readdirSync(outside), []);
    }
  });

  it('refuses a symbolic link in the place of the report file', () => {
    const repo = project();
    const outside = join(makeTempDir(), 'target.md');
    writeFileSync(outside, 'keep');
    mkdirSync(join(repo, 'docs/reviews/t1'), { recursive: true });
    symlinkSync(outside, join(repo, 'docs/reviews/t1/round-1.md'));
    assert.equal(code(writeReport(repo, at('t1', 1, true), 'x')), 'REVIEW_REPORT_PATH');
    assert.equal(readFileSync(outside, 'utf8'), 'keep');
  });

  it('refuses a file where a folder must be, and a task id that would leave the project', () => {
    const repo = project();
    writeFileSync(join(repo, 'docs'), 'a file');
    assert.equal(code(writeReport(repo, at('t1', 1), 'x')), 'REVIEW_REPORT_PATH');
    assert.equal(code(writeReport(repo, at('../../etc', 1), 'x')), 'REVIEW_REPORT_PATH');
    assert.equal(existsSync(join(repo, '..', '..', 'etc')), false);
  });

  it('reports REVIEW_IO when the project folder is missing', () => {
    assert.equal(code(writeReport(join(makeTempDir(), 'missing'), at('t1', 1), 'x')), 'REVIEW_IO');
  });
});
