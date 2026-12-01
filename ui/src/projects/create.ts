import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { describeError, errnoCode, fail, ok, type Result } from '../result.js';

const GIT_INIT_TIMEOUT_MS = 15_000;
const STDERR_TAIL_CHARS = 300;

/** Makes the folder and any missing parents. `path` must already be checked against the project roots. */
export function makeDirectory(path: string): Result<void> {
  try {
    mkdirSync(path, { recursive: true });
    return ok(undefined);
  } catch (error) {
    return fail('PROJECT_CREATE_FAILED', `Cannot create ${path}: ${describeError(error)}. Check the permissions of its parent folder or pick another folder.`);
  }
}

/** Runs `git init` in an existing folder. */
export function gitInit(path: string): Promise<Result<void>> {
  return new Promise((resolve) => {
    execFile('git', ['init', '-q', path], { timeout: GIT_INIT_TIMEOUT_MS, encoding: 'utf8' }, (error, _stdout, stderr) => {
      if (error === null) {
        resolve(ok(undefined));
      } else if (errnoCode(error) === 'ENOENT') {
        resolve(fail('GIT_NOT_FOUND', 'The git binary was not found on PATH. Install git, then try again.'));
      } else {
        const tail = stderr.trim().slice(-STDERR_TAIL_CHARS);
        resolve(fail('GIT_INIT_FAILED', `git init failed in ${path}: ${tail === '' ? describeError(error) : tail}. Run "git init" there by hand to see why.`));
      }
    });
  });
}
