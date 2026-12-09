import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocumentFile } from '../../../src/api/feature-contract.js';
import { fileLabel, sortedFiles } from './document-file-bar.js';

function file(path: string, text = ''): DocumentFile {
  return { path, bytes: text.length, sha256: 'x', text, truncated: false, error: null };
}

const BASE = 'changes/img';
const PLAN = JSON.stringify({ slices: [`${BASE}/slices/schema/slice.json`, `${BASE}/slices/upload/slice.json`] });
const FILES = [file(`${BASE}/change.json`, PLAN), file(`${BASE}/slices/upload/brief.md`), file(`${BASE}/slices/upload/slice.json`), file(`${BASE}/slices/schema/brief.md`), file(`${BASE}/slices/schema/checks.json`)];

describe('the files of a document, for a reader', () => {
  it('puts the briefs first in the order of the plan and the other files apart', () => {
    const { read, technical } = sortedFiles(FILES);
    assert.deepEqual(read.map((entry) => entry.path), [`${BASE}/slices/schema/brief.md`, `${BASE}/slices/upload/brief.md`]);
    assert.deepEqual(technical.map((entry) => entry.path), [`${BASE}/change.json`, `${BASE}/slices/upload/slice.json`, `${BASE}/slices/schema/checks.json`]);
  });

  it('names a brief by the number and name of its part, and another file by its path', () => {
    assert.equal(fileLabel(file(`${BASE}/slices/upload/brief.md`), FILES), '2 · upload');
    assert.equal(fileLabel(file(`${BASE}/slices/schema/checks.json`), FILES), 'slices/schema/checks.json');
    assert.equal(fileLabel(file(`${BASE}/design.md`), FILES), 'design.md');
  });

  it('keeps the order it got when no plan lists the parts', () => {
    const loose = [file(`${BASE}/design.md`), file(`${BASE}/feature-checks.json`)];
    assert.deepEqual(sortedFiles(loose).read.map((entry) => entry.path), [`${BASE}/design.md`]);
  });
});
