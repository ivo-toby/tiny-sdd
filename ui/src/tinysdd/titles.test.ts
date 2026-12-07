import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { briefTitle, createTitleReader, MAX_TITLE_CHARS } from './titles.js';

function task(brief: string): { brief: string; title: string | null; summary: null } {
  return { brief, title: null, summary: null };
}

describe('briefTitle', () => {
  it('takes the first heading with its marks stripped', () => {
    assert.equal(briefTitle('intro line\n\n## Slice the list ##\n\nbody\n# Later'), 'Slice the list');
  });

  it('falls back to the first non-empty line, and to null for an empty brief', () => {
    assert.equal(briefTitle('\n\n  Plain first line  \nsecond'), 'Plain first line');
    assert.equal(briefTitle('  \n\n'), null);
  });

  it('ignores a # line inside a code fence and an empty heading', () => {
    assert.equal(briefTitle('```sh\n# comment\n```\n#\n# Real title'), 'Real title');
  });

  it('cuts a long title at 120 characters', () => {
    const title = briefTitle(`# ${'word '.repeat(60)}`);
    assert.ok(title !== null && title.length <= MAX_TITLE_CHARS);
    assert.ok(title.endsWith('…'));
  });
});

describe('createTitleReader', () => {
  it('reads a brief again only when its file changed', async () => {
    const project = makeTempDir();
    mkdirSync(join(project, 'briefs'));
    const file = join(project, 'briefs', 'a.md');
    writeFileSync(file, '# First\n');
    const reader = createTitleReader(project);
    assert.equal((await reader.withTitles([task('briefs/a.md')]))[0]?.title, 'First');
    const before = Date.now() / 1000 + 5;
    writeFileSync(file, '# Second\n');
    utimesSync(file, before, before);
    assert.equal((await reader.withTitles([task('briefs/a.md')]))[0]?.title, 'Second');
  });

  it('gives null for a missing brief or one that leaves the project', async () => {
    const project = makeTempDir();
    const reader = createTitleReader(project);
    const found = await reader.withTitles([task('briefs/none.md'), task('../outside.md')]);
    assert.deepEqual(found.map((one) => one.title), [null, null]);
  });
});

describe('createTitleReader summary', () => {
  it('adds the summary of the brief and reads it again when the file changes', async () => {
    const project = makeTempDir();
    mkdirSync(join(project, 'briefs'));
    const file = join(project, 'briefs', 'a.md');
    writeFileSync(file, '# A\n\n## Outcome and boundaries\n\nFirst outcome.\n');
    const reader = createTitleReader(project);
    assert.deepEqual((await reader.withTitles([task('briefs/a.md')]))[0]?.summary, { source: 'outcome', built: 'First outcome.', doneWhen: null });
    writeFileSync(file, '# A\n\n## For the operator\n\nWhat gets built:\n- Second.\n\n## Outcome and boundaries\n\nFirst outcome.\n');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    assert.deepEqual((await reader.withTitles([task('briefs/a.md')]))[0]?.summary, { source: 'operator', built: '- Second.', doneWhen: null });
    assert.equal((await reader.withTitles([task('briefs/missing.md')]))[0]?.summary, null);
  });
});
