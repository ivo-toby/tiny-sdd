import { open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { describeError, errnoCode, fail, ok, type Result } from '../result.js';

export const MAX_TASK_FILE_BYTES = 262_144;

export interface TaskFile {
  readonly path: string;
  readonly text: string;
  readonly truncated: boolean;
}

function contains(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function outside(named: string): Result<never> {
  return fail('FILE_OUTSIDE_PROJECT', `${named} is not a regular file inside the project.`);
}

async function realPath(path: string, named: string): Promise<Result<string>> {
  try {
    return ok(await realpath(path));
  } catch (error) {
    const missing = errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ENOTDIR';
    return fail('FILE_NOT_FOUND', missing ? `${named} does not exist.` : `${named} cannot be read: ${describeError(error)}`);
  }
}

async function readHead(path: string, named: string): Promise<Result<TaskFile>> {
  try {
    const handle = await open(path, 'r');
    try {
      if (!(await handle.stat()).isFile()) {
        return outside(named);
      }
      const buffer = Buffer.alloc(MAX_TASK_FILE_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, Math.min(bytesRead, MAX_TASK_FILE_BYTES)).toString('utf8');
      return ok({ path: named, text, truncated: bytesRead > MAX_TASK_FILE_BYTES });
    } finally {
      await handle.close();
    }
  } catch (error) {
    return fail('FILE_NOT_FOUND', `${named} cannot be read: ${describeError(error)}`);
  }
}

/**
 * Reads a file a task names. The name is resolved against the project root and
 * through symlinks; anything that lands outside the root or is not a regular
 * file is refused, before and after resolving.
 */
export async function readTaskFile(projectPath: string, named: string): Promise<Result<TaskFile>> {
  const root = await realPath(projectPath, 'The project folder');
  if (!root.ok) {
    return root;
  }
  const wanted = resolve(root.value, named);
  if (!contains(root.value, wanted)) {
    return outside(named);
  }
  const real = await realPath(wanted, named);
  if (!real.ok) {
    return real;
  }
  return contains(root.value, real.value) ? readHead(real.value, named) : outside(named);
}
