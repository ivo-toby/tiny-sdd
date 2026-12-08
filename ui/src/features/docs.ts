import { mkdirSync, statSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { MAX_TASK_FILE_BYTES, readProjectFile } from '../api/task-files.js';
import { writeFileAtomic } from '../projects/registry.js';
import { describeError, fail, isRecord, ok, type Result } from '../result.js';
import type { ChangeFile } from '../tinysdd/change-types.js';

/** A file of a document is shown up to this many bytes; a longer one is cut and flagged. */
const PERMISSION_BITS = 0o777;
export const MAX_DOC_FILE_BYTES = MAX_TASK_FILE_BYTES;
/** A proposal is applied only to a file that fits whole in this many bytes. */
const MAX_EDIT_BYTES = 2_097_152;
const FILE_MODE = 0o644;
const DEFAULT_DIR_MODE = 0o755;
const MAX_SLICE_JSON_BYTES = 65_536;

/** `changes/<id>`: the one folder the daemon writes documents in. */
export function changeFolder(featureId: string): string {
  return `changes/${featureId}`;
}

/** When the folder of a change was made: its birth time, or its last change where the file system keeps no birth time. Null when it cannot be read. */
export async function featureCreatedAt(projectPath: string, featureId: string): Promise<string | null> {
  try {
    const info = await stat(join(projectPath, changeFolder(featureId)));
    return new Date(info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs).toISOString();
  } catch {
    return null;
  }
}

export interface DocFileView {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly error: { readonly code: string; readonly message: string } | null;
}

/** The text of each file the CLI lists for a document, read inside `changes/<id>/` and never through a link that leaves it. */
export function readDocFiles(projectPath: string, featureId: string, files: readonly ChangeFile[]): Promise<DocFileView[]> {
  return Promise.all(
    files.map(async (file): Promise<DocFileView> => {
      const read = await readProjectFile(projectPath, file.path, MAX_DOC_FILE_BYTES, changeFolder(featureId));
      const base = { path: file.path, bytes: file.bytes, sha256: file.sha256 };
      return read.ok ? { ...base, text: read.value.text, truncated: read.value.truncated, error: null } : { ...base, text: '', truncated: false, error: { code: read.error.code, message: read.error.message } };
    }),
  );
}

/** Non-overlapping occurrences of `needle` in `text`. */
export function countOccurrences(text: string, needle: string): number {
  if (needle === '') {
    return 0;
  }
  let count = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
    count += 1;
  }
  return count;
}

/** The stubs a skipped design needs so `change.json` still resolves (#256: a skipped design still needs both files). */
export function designStubs(by: string, reason: string): { readonly design: string; readonly checks: string } {
  const design = `# Design skipped\n\nThe operator skipped the design of this change (by ${by}): ${reason}\n\nThis file only exists because the change descriptor names it. The brief and the slices carry the requirements.\n`;
  const checks = `${JSON.stringify({ schemaVersion: 1, dependencyMounts: [], checks: [{ id: 'design-skipped-placeholder', argv: ['node', '-e', 'process.exit(0)'], timeoutMs: 10_000, criteria: [] }] }, null, 2)}\n`;
  return { design, checks };
}

/** A file path of a document: relative, inside `changes/<id>/`, no `..`. */
export function isDocPath(featureId: string, file: string): boolean {
  const base = `${changeFolder(featureId)}/`;
  return file.startsWith(base) && !isAbsolute(file) && !file.includes('\0') && !file.split('/').includes('..') && !file.includes('\\');
}

async function realInside(projectPath: string, featureId: string, file: string): Promise<Result<string>> {
  try {
    const root = await realpath(projectPath);
    const folder = await realpath(join(root, changeFolder(featureId)));
    const real = await realpath(join(root, file));
    const inner = relative(folder, real);
    return inner === '' || inner.startsWith('..') || isAbsolute(inner) || inner.split(sep).includes('..') ? fail('FEATURE_FILE_INVALID', `${file} resolves outside ${changeFolder(featureId)}/.`) : ok(real);
  } catch (error) {
    return fail('FEATURE_FILE_INVALID', `${file} cannot be resolved: ${describeError(error)}`);
  }
}

export interface Edit {
  readonly file: string;
  readonly old: string;
  readonly new: string;
}

/** Checks the edit against the file as it is now: the quoted text must occur exactly once. */
export async function checkEdit(projectPath: string, featureId: string, edit: Edit): Promise<Result<{ readonly real: string; readonly text: string }>> {
  if (!isDocPath(featureId, edit.file)) {
    return fail('FEATURE_FILE_INVALID', `${edit.file} is not a file inside ${changeFolder(featureId)}/.`);
  }
  const real = await realInside(projectPath, featureId, edit.file);
  if (!real.ok) {
    return real;
  }
  const read = await readProjectFile(projectPath, edit.file, MAX_EDIT_BYTES, changeFolder(featureId));
  if (!read.ok) {
    return read;
  }
  if (read.value.truncated) {
    return fail('FEATURE_FILE_INVALID', `${edit.file} is longer than ${String(MAX_EDIT_BYTES)} bytes, so no proposal is applied to it.`);
  }
  const found = countOccurrences(read.value.text, edit.old);
  if (found === 0) {
    return fail('FEATURE_QUOTE_NOT_FOUND', `The quoted text no longer occurs in ${edit.file}. The file changed since the proposal; ask the writer again.`);
  }
  return found > 1 ? fail('FEATURE_QUOTE_AMBIGUOUS', `The quoted text occurs ${String(found)} times in ${edit.file}, so the daemon cannot tell which one to replace. Ask the writer for a longer quote.`) : ok({ real: real.value, text: read.value.text });
}

/** Replaces the one occurrence and writes the file atomically; the caller has checked the document's digest. */
export async function applyEdit(projectPath: string, featureId: string, edit: Edit): Promise<Result<void>> {
  const checked = await checkEdit(projectPath, featureId, edit);
  if (!checked.ok) {
    return checked;
  }
  const at = checked.value.text.indexOf(edit.old);
  const next = `${checked.value.text.slice(0, at)}${edit.new}${checked.value.text.slice(at + edit.old.length)}`;
  try {
    const mode = statSync(checked.value.real).mode & PERMISSION_BITS;
    writeFileAtomic(checked.value.real, next, undefined, mode === 0 ? FILE_MODE : mode);
    return ok(undefined);
  } catch (error) {
    return fail('FEATURE_IO', `Cannot write ${edit.file}: ${describeError(error)}`);
  }
}

/** Writes `text` to `changes/<id>/<name>` only when the file does not exist; never replaces. Returns whether it wrote. */
export function writeIfMissing(projectPath: string, featureId: string, name: string, text: string): Result<boolean> {
  const file = join(projectPath, changeFolder(featureId), name);
  try {
    statSync(file);
    return ok(false);
  } catch {
    // Missing: write it below.
  }
  try {
    mkdirSync(dirname(file), { recursive: true, mode: DEFAULT_DIR_MODE });
    writeFileAtomic(file, text, undefined, FILE_MODE);
    return ok(true);
  } catch (error) {
    return fail('FEATURE_IO', `Cannot write ${changeFolder(featureId)}/${name}: ${describeError(error)}`);
  }
}

const MAX_SLICES = 200;

/** How many open decisions the slice files list: entries of `openDecisions` in each `slices/<id>/slice.json`. The validator refuses a plan with any. */
export async function countOpenDecisions(projectPath: string, featureId: string): Promise<number> {
  let names: string[];
  try {
    names = (await readdir(join(projectPath, changeFolder(featureId), 'slices'), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).slice(0, MAX_SLICES);
  } catch {
    return 0;
  }
  const counts = await Promise.all(
    names.map(async (name) => {
      const read = await readProjectFile(projectPath, `${changeFolder(featureId)}/slices/${name}/slice.json`, MAX_SLICE_JSON_BYTES, changeFolder(featureId));
      if (!read.ok) {
        return 0;
      }
      try {
        const parsed: unknown = JSON.parse(read.value.text);
        const open = isRecord(parsed) ? parsed['openDecisions'] : undefined;
        return Array.isArray(open) ? open.length : 0;
      } catch {
        return 0;
      }
    }),
  );
  return counts.reduce((sum, count) => sum + count, 0);
}
