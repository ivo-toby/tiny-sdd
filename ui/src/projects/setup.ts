import { statSync } from 'node:fs';
import { basename } from 'node:path';
import type { SetupInitData, SetupInspection, SetupOptionsData, SetupRegisterData, SetupState } from '../api/contract.js';
import { errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import type { InitWorker, TinysddClient } from '../tinysdd/client.js';
import { gitInit, makeDirectory } from './create.js';
import { addProject, findRegisteredProject, loadRegistry, type ProjectRef } from './registry.js';
import { checkInsideRoots } from './roots.js';
import { checkConfig, checkGit, checkInitialised, TINYSDD_CONFIG } from './validate.js';

export interface SetupContext {
  readonly dataDir: string;
  readonly binaryPath: string;
  /** The project roots; every path the page names is checked against them first. */
  readonly roots: readonly string[];
  readonly client: TinysddClient;
}

export interface CreateRequest {
  readonly path: string;
  /** Make the folder when it does not exist. */
  readonly createDirectory: boolean;
  /** Run `git init` when the folder is not in a git work tree. */
  readonly gitInit: boolean;
}

export interface InitRequest {
  /** Either a path (checked against the roots) or the id of a registered project. */
  readonly target: { readonly path: string } | { readonly projectId: string };
  readonly worker?: InitWorker;
}

export interface RegisterRequest {
  readonly path: string;
  readonly name?: string;
}

type Kind = 'missing' | 'not_a_directory' | 'directory';

function found(path: string, state: SetupState, message: string, extra: Partial<Pick<SetupInspection, 'code' | 'projectId'>> = {}): Result<SetupInspection> {
  return ok({ path, state, message, code: extra.code ?? null, projectId: extra.projectId ?? null, suggestedName: basename(path) });
}

function kindOf(path: string): Result<Kind> {
  try {
    return ok(statSync(path).isDirectory() ? 'directory' : 'not_a_directory');
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT') {
      return ok('missing');
    }
    if (code === 'ENOTDIR') {
      return ok('not_a_directory');
    }
    return fail('PROJECT_PATH_MISSING', `${path} cannot be read (${code ?? 'unknown error'}). Check its permissions or pick another folder.`);
  }
}

function cliCodeOf(details: unknown): string | null {
  return isRecord(details) && typeof details['code'] === 'string' ? details['code'] : null;
}

async function inspectContents(path: string, binaryPath: string): Promise<Result<SetupInspection>> {
  const git = await checkGit(path);
  if (!git.ok) {
    return git.error.code === 'PROJECT_NOT_A_GIT_REPO'
      ? found(path, 'no_git', `${path} is not in a git work tree. Run git init here, then continue.`, { code: git.error.code })
      : git;
  }
  const initialised = checkInitialised(path);
  if (!initialised.ok) {
    return found(path, 'not_initialised', `${path} has no ${TINYSDD_CONFIG}. Initialise it with TinySDD to continue.`, { code: initialised.error.code });
  }
  const config = await checkConfig(path, binaryPath);
  if (!config.ok) {
    const code = cliCodeOf(config.error.details);
    return found(path, 'config_invalid', `${config.error.message} Fix the file by hand, then check again.`, { code: code ?? config.error.code });
  }
  return found(path, 'ready', `${path} is a git project initialised for TinySDD. It can be registered.`);
}

async function inspectReal(context: SetupContext, path: string): Promise<Result<SetupInspection>> {
  const kind = kindOf(path);
  if (!kind.ok) {
    return kind;
  }
  if (kind.value === 'missing') {
    return found(path, 'missing', `${path} does not exist. Create it with a git repository, or pick another folder.`);
  }
  if (kind.value === 'not_a_directory') {
    return found(path, 'not_a_directory', `${path} is not a folder (or a part of the path is a file). Pick the project folder.`);
  }
  const registered = findRegisteredProject(context.dataDir, path);
  const contents = await inspectContents(path, context.binaryPath);
  if (!registered.ok) {
    return registered;
  }
  return contents.ok && registered.value !== undefined ? ok(withRegistration(contents.value, registered.value)) : contents;
}

/** A registered folder that is fine is `registered`; one that is not keeps its own state, so the page can repair it. */
function withRegistration(inspection: SetupInspection, project: ProjectRef): SetupInspection {
  if (inspection.state === 'ready') {
    return { ...inspection, state: 'registered', message: `${inspection.path} is already registered as "${project.name}".`, projectId: project.id };
  }
  return { ...inspection, projectId: project.id };
}

/** What a path is, without changing anything. A path outside the roots is a state, not an error. */
export async function inspectPath(context: SetupContext, path: string): Promise<Result<SetupInspection>> {
  const checked = checkInsideRoots(path, context.roots);
  if (checked.ok) {
    return inspectReal(context, checked.value);
  }
  return checked.error.code === 'PATH_OUTSIDE_ROOTS' ? found(path, 'outside_roots', checked.error.message, { code: checked.error.code }) : checked;
}

async function ensureGit(path: string): Promise<Result<void>> {
  const git = await checkGit(path);
  if (git.ok || git.error.code !== 'PROJECT_NOT_A_GIT_REPO') {
    return git;
  }
  return gitInit(path);
}

/** Only what the request asks for: the folder, and `git init`. The folder is checked against the roots first. */
export async function createProject(context: SetupContext, request: CreateRequest): Promise<Result<SetupInspection>> {
  const checked = checkInsideRoots(request.path, context.roots);
  if (!checked.ok) {
    return checked;
  }
  const kind = kindOf(checked.value);
  if (!kind.ok) {
    return kind;
  }
  if (kind.value === 'not_a_directory') {
    return fail('PROJECT_NOT_A_DIRECTORY', `${checked.value} is not a folder (or a part of the path is a file). Pick another path.`);
  }
  if (kind.value === 'missing') {
    if (!request.createDirectory) {
      return fail('PROJECT_PATH_MISSING', `${checked.value} does not exist. Ask to create it, or pick another folder.`);
    }
    const made = makeDirectory(checked.value);
    if (!made.ok) {
      return made;
    }
  }
  const git = request.gitInit ? await ensureGit(checked.value) : ok(undefined);
  return git.ok ? inspectReal(context, checked.value) : git;
}

function resolveTarget(context: SetupContext, target: InitRequest['target']): Result<string> {
  if ('path' in target) {
    return checkInsideRoots(target.path, context.roots);
  }
  const loaded = loadRegistry(context.dataDir);
  if (!loaded.ok) {
    return loaded;
  }
  const project = loaded.value.projects.find((item) => item.id === target.projectId);
  return project === undefined ? fail('PROJECT_NOT_FOUND', 'No registered project has that id. Reload the page.') : ok(project.path);
}

/** Runs `tinysdd init` through the CLI; the daemon writes nothing in `.tinysdd` itself. */
export async function initProject(context: SetupContext, request: InitRequest): Promise<Result<SetupInitData>> {
  const path = resolveTarget(context, request.target);
  if (!path.ok) {
    return path;
  }
  const kind = kindOf(path.value);
  if (!kind.ok) {
    return kind;
  }
  if (kind.value !== 'directory') {
    return fail('PROJECT_PATH_MISSING', `${path.value} is not an existing folder. Create it first.`);
  }
  if (checkInitialised(path.value).ok) {
    return fail('PROJECT_ALREADY_INITIALISED', `${path.value} already has ${TINYSDD_CONFIG}, and init would not change it. Use "Check again" if the project still shows as unavailable.`);
  }
  const ran = await context.client.init(path.value, request.worker);
  if (!ran.ok) {
    return ran;
  }
  const inspection = await inspectReal(context, path.value);
  return inspection.ok ? ok({ configCreated: ran.value.configCreated, profile: ran.value.profile, inspection: inspection.value }) : inspection;
}

/** The model profiles for the worker choice; the folder must exist, since the CLI reads its project profiles. */
export async function setupOptions(context: SetupContext, path: string): Promise<Result<SetupOptionsData>> {
  const checked = checkInsideRoots(path, context.roots);
  if (!checked.ok) {
    return checked;
  }
  const kind = kindOf(checked.value);
  if (!kind.ok) {
    return kind;
  }
  return kind.value === 'directory' ? context.client.models(checked.value) : fail('PROJECT_PATH_MISSING', `${checked.value} is not an existing folder. Create it first.`);
}

export async function registerProject(context: SetupContext, request: RegisterRequest): Promise<Result<SetupRegisterData>> {
  const checked = checkInsideRoots(request.path, context.roots);
  if (!checked.ok) {
    return checked;
  }
  const added = await addProject(context.dataDir, context.binaryPath, checked.value, request.name === undefined ? {} : { name: request.name });
  return added.ok ? ok({ project: { id: added.value.id, name: added.value.name, path: added.value.path } }) : added;
}
