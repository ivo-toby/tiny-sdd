import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { errnoCode, fail, ok, type Result } from '../result.js';

/** True when `path` is `root` or below it. Both must be resolved (absolute, no `..`). */
export function isInside(root: string, path: string): boolean {
  const way = relative(root, path);
  return way === '' || (way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way));
}

/**
 * The real path of the nearest ancestor that exists, with the part that does not exist yet appended.
 * A symbolic link on the way is followed, so the answer is where a file would really land.
 */
export function realPathWithTail(path: string): Result<string> {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    try {
      return ok(join(realpathSync(current), ...tail));
    } catch (error) {
      const code = errnoCode(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return fail('PROJECT_PATH_MISSING', `The path ${path} cannot be read (${code ?? 'unknown error'}). Check its permissions or pick another folder.`);
      }
      if (code === 'ENOENT' && isLink(current)) {
        return fail('PATH_OUTSIDE_ROOTS', `${current} is a symbolic link that leads nowhere, so where ${path} would land cannot be checked. Remove the link or pick another folder.`);
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return ok(join(current, ...tail));
    }
    tail.unshift(basename(current));
    current = parent;
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function outside(path: string, roots: readonly string[]): Result<never> {
  return fail(
    'PATH_OUTSIDE_ROOTS',
    `${path} is not inside a project root (${roots.join(', ')}). Pick a folder inside one of them, or add its parent to "projectRoots" in the tiny-sdd-ui config file and restart the daemon.`,
  );
}

/**
 * The page may only touch folders inside a project root. The path is checked as written (after `..` is
 * resolved) and again through symbolic links, so a link inside a root cannot lead out of it.
 * Returns the real path to use for every later step, so nothing re-resolves it.
 */
export function checkInsideRoots(path: string, roots: readonly string[]): Result<string> {
  if (!isAbsolute(path) || path.includes('\0')) {
    return fail('INVALID_BODY', 'The path must be absolute, for example /home/you/code/my-app.');
  }
  const lexical = resolve(path);
  const realRoots = roots.map((root) => {
    const found = realPathWithTail(resolve(root));
    return found.ok ? found.value : resolve(root);
  });
  const candidates = [...roots.map((root) => resolve(root)), ...realRoots];
  if (!candidates.some((root) => isInside(root, lexical))) {
    return outside(path, roots);
  }
  const real = realPathWithTail(lexical);
  if (!real.ok) {
    return real;
  }
  return realRoots.some((root) => isInside(root, real.value)) ? ok(real.value) : outside(path, roots);
}
