import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { statSync, type Stats } from 'node:fs';
import { errnoCode, fail, ok, type Failure, type Result } from '../result.js';
import type { ControllerOverride } from '../conversations/settings.js';
import type { ReviewConfig, ReviewerOverride } from '../review/settings.js';
import { createTinysddClient } from '../tinysdd/client.js';

export interface ProjectRef {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly addedAt: string;
  /** Overrides the daemon's `controller` provider, model and thinking level for this project's conversations. */
  readonly controller?: ControllerOverride;
  /** Overrides the daemon's `reviewer` provider, model and thinking level for this project. */
  readonly reviewer?: ReviewerOverride;
  /** Overrides the daemon's `review` keys for this project. */
  readonly review?: ReviewConfig;
  /** Overrides the daemon's `documentReviewer` provider, model and thinking level for this project. */
  readonly documentReviewer?: ReviewerOverride;
}

export type ProjectStatus =
  | (ProjectRef & { readonly available: true })
  | (ProjectRef & { readonly available: false; readonly reason: Failure });

const GIT_TIMEOUT_MS = 10_000;
const CLI_TIMEOUT_MS = 30_000;
export const TINYSDD_CONFIG = join('.tinysdd', 'config.json');

function statOrError(path: string): { readonly stat: Stats } | { readonly code: string | undefined } {
  try {
    return { stat: statSync(path) };
  } catch (error) {
    return { code: errnoCode(error) };
  }
}

function checkPath(path: string): Result<void> {
  const found = statOrError(path);
  if ('code' in found) {
    const why = found.code === 'ENOENT' || found.code === 'ENOTDIR' ? 'does not exist' : `cannot be read (${found.code ?? 'unknown error'})`;
    return fail('PROJECT_PATH_MISSING', `The project path ${path} ${why}.`);
  }
  return found.stat.isDirectory() ? ok(undefined) : fail('PROJECT_NOT_A_DIRECTORY', `The project path ${path} is not a directory.`);
}

export function checkGit(path: string): Promise<Result<void>> {
  return new Promise((resolve) => {
    execFile('git', ['-C', path, 'rev-parse', '--is-inside-work-tree'], { timeout: GIT_TIMEOUT_MS, encoding: 'utf8' }, (error, stdout) => {
      if (error !== null && errnoCode(error) === 'ENOENT') {
        resolve(fail('GIT_NOT_FOUND', 'The git binary was not found on PATH; it is needed to check that a project is a git work tree.'));
      } else if (error !== null || stdout.trim() !== 'true') {
        resolve(fail('PROJECT_NOT_A_GIT_REPO', `${path} is not a git work tree. Run "git init" in that folder first.`));
      } else {
        resolve(ok(undefined));
      }
    });
  });
}

export function checkInitialised(path: string): Result<void> {
  const found = statOrError(join(path, TINYSDD_CONFIG));
  return 'stat' in found && found.stat.isFile()
    ? ok(undefined)
    : fail('PROJECT_NOT_INITIALISED', `${path} has no ${TINYSDD_CONFIG}. Run "tinysdd init" in that folder.`);
}

export async function checkConfig(path: string, binaryPath: string): Promise<Result<void>> {
  const client = createTinysddClient({ binary: binaryPath, timeoutMs: CLI_TIMEOUT_MS, lockedRetries: 0 });
  const ran = await client.run(path, ['config', 'validate']);
  if (ran.ok) {
    return ok(undefined);
  }
  const { cli } = ran.error;
  if (cli !== undefined) {
    return fail('PROJECT_CONFIG_INVALID', `The TinySDD config of ${path} is invalid (${cli.code}): ${cli.message}`, {
      code: cli.code,
      message: cli.message,
    });
  }
  return fail('PROJECT_CONFIG_INVALID', `Could not validate the TinySDD config of ${path}: ${ran.error.message}`, {
    code: ran.error.code,
    message: ran.error.message,
  });
}

/** Checks, in order: path, directory, git work tree, .tinysdd/config.json, `tinysdd config validate`. */
export async function validateProjectPath(path: string, binaryPath: string): Promise<Result<void>> {
  const steps = [
    (): Result<void> => checkPath(path),
    (): Promise<Result<void>> => checkGit(path),
    (): Result<void> => checkInitialised(path),
    (): Promise<Result<void>> => checkConfig(path, binaryPath),
  ];
  for (const step of steps) {
    const result = await step();
    if (!result.ok) {
      return result;
    }
  }
  return ok(undefined);
}

export async function validateProjects(projects: readonly ProjectRef[], binaryPath: string): Promise<ProjectStatus[]> {
  return Promise.all(
    projects.map(async (project): Promise<ProjectStatus> => {
      const result = await validateProjectPath(project.path, binaryPath);
      return result.ok
        ? { ...project, available: true }
        : { ...project, available: false, reason: result.error };
    }),
  );
}
