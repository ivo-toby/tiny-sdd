import { fail, ok, type Result } from '../result.js';
import type { DiffLinesData } from './contract.js';
import { readChain } from './lineage.js';
import { isPlainRelative, readRunBytes } from './run-files.js';
import { splitLines } from './text-diff.js';

export const MAX_LINES_PER_REQUEST = 500;
const MAX_FILE_BYTES = 2_097_152;
const BINARY_SNIFF_BYTES = 8000;

export interface LinesRequest {
  readonly runId: string;
  readonly path: string;
  /** The first line to return, from 1. */
  readonly from: number;
  readonly count: number;
}

/**
 * Lines of the new side of a file the run's lineage changed, read from the run's retained
 * `workspace-after/`. Only paths the lineage recorded as changed can be asked for.
 */
export async function readLines(projectPath: string, ask: LinesRequest): Promise<Result<DiffLinesData>> {
  const { runId, path, from, count } = ask;
  const chain = await readChain(projectPath, runId);
  if (!chain.ok) {
    return chain;
  }
  const last = chain.value.records.at(-1);
  if (last === undefined || !isPlainRelative(path) || !chain.value.records.some((record) => record.changed.includes(path))) {
    return fail('FILE_OUTSIDE_PROJECT', `${path} is not a file this run or its lineage changed.`);
  }
  const read = await readRunBytes(last.dir, `workspace-after/${path}`, MAX_FILE_BYTES);
  if (!read.ok) {
    return read;
  }
  if (read.value.bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
    return fail('INVALID_QUERY', `${path} is a binary file.`);
  }
  const all = splitLines(read.value.bytes.toString('utf8'));
  const slice = all.slice(from - 1, from - 1 + Math.min(count, MAX_LINES_PER_REQUEST)).map((line) => line.replace(/\r?\n$/u, ''));
  return ok({ path, from, lines: slice, eof: !read.value.truncated && from - 1 + slice.length >= all.length });
}
