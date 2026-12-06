import { randomBytes } from 'node:crypto';
import { closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { parseControllerOverride } from '../conversations/settings.js';
import { parseReviewConfig, parseReviewerOverride } from '../review/settings.js';
import { describeError, errnoCode, fail, isRecord, ok, type Result } from '../result.js';
import { validateProjectPath, validateProjects, type ProjectRef, type ProjectStatus } from './validate.js';

export type { ProjectRef, ProjectStatus } from './validate.js';

export const REGISTRY_FILE_NAME = 'projects.json';
const SCHEMA_VERSION = 1;
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const TEMP_SUFFIX_BYTES = 6;
const FALLBACK_SLUG = 'project';

export interface Registry {
  readonly schemaVersion: 1;
  readonly projects: readonly ProjectRef[];
}

export function registryPath(dataDir: string): string {
  return join(dataDir, REGISTRY_FILE_NAME);
}

function invalid(file: string, problem: string): Result<never> {
  return fail('REGISTRY_INVALID', `Invalid project registry ${file}: ${problem}`);
}

type Overrides = Pick<ProjectRef, 'controller' | 'reviewer' | 'review' | 'documentReviewer'>;

/** The optional per-project overrides; the first one that does not parse is the error. */
function parseOverrides(raw: Record<string, unknown>): Overrides | Error {
  const controller = parseControllerOverride(raw['controller']);
  const reviewer = parseReviewerOverride(raw['reviewer']);
  const review = parseReviewConfig(raw['review']);
  const documentReviewer = parseReviewerOverride(raw['documentReviewer'], 'documentReviewer');
  const problem = [controller, reviewer, review, documentReviewer].find((part): part is Error => part instanceof Error);
  if (problem !== undefined) {
    return problem;
  }
  return {
    ...(controller instanceof Error || controller === undefined ? {} : { controller }),
    ...(reviewer instanceof Error || reviewer === undefined ? {} : { reviewer }),
    ...(review instanceof Error || review === undefined ? {} : { review }),
    ...(documentReviewer instanceof Error || documentReviewer === undefined ? {} : { documentReviewer }),
  };
}

function parseProject(raw: unknown, file: string, index: number): Result<ProjectRef> {
  const where = `projects[${String(index)}]`;
  if (!isRecord(raw)) {
    return invalid(file, `${where} must be an object`);
  }
  const { id, path, name, addedAt } = raw;
  if (typeof id !== 'string' || id === '' || typeof name !== 'string' || typeof addedAt !== 'string') {
    return invalid(file, `${where} needs string "id", "name" and "addedAt"`);
  }
  if (typeof path !== 'string' || !isAbsolute(path)) {
    return invalid(file, `${where}.path must be an absolute path`);
  }
  const overrides = parseOverrides(raw);
  return overrides instanceof Error ? invalid(file, `${where}: ${overrides.message}`) : ok({ id, path, name, addedAt, ...overrides });
}

export function parseRegistry(raw: unknown, file: string): Result<Registry> {
  if (!isRecord(raw)) {
    return invalid(file, 'the top level must be a JSON object');
  }
  if (raw['schemaVersion'] !== SCHEMA_VERSION) {
    return fail(
      'REGISTRY_UNSUPPORTED_VERSION',
      `Project registry ${file} has schemaVersion ${JSON.stringify(raw['schemaVersion'])}; this tiny-sdd-ui reads ${String(SCHEMA_VERSION)}. The file was left untouched.`,
    );
  }
  const list = raw['projects'];
  if (!Array.isArray(list)) {
    return invalid(file, '"projects" must be an array');
  }
  const projects: ProjectRef[] = [];
  for (const [index, item] of list.entries()) {
    const parsed = parseProject(item, file, index);
    if (!parsed.ok) {
      return parsed;
    }
    if (projects.some((existing) => existing.id === parsed.value.id)) {
      return invalid(file, `duplicate id "${parsed.value.id}"`);
    }
    projects.push(parsed.value);
  }
  return ok({ schemaVersion: SCHEMA_VERSION, projects });
}

/** Returns an empty registry when the file does not exist; any other problem is an error. */
export function loadRegistry(dataDir: string): Result<Registry> {
  const file = registryPath(dataDir);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      return ok({ schemaVersion: SCHEMA_VERSION, projects: [] });
    }
    return fail('REGISTRY_IO', `Cannot read project registry ${file}: ${describeError(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return invalid(file, 'not valid JSON');
  }
  return parseRegistry(parsed, file);
}

/** Temp file in the target directory, fsync, then rename, so readers never see a partial file. */
export function writeFileAtomic(file: string, text: string, rename: (from: string, to: string) => void = renameSync, mode: number = PRIVATE_FILE_MODE): void {
  const temp = `${file}.${String(process.pid)}.${randomBytes(TEMP_SUFFIX_BYTES).toString('hex')}.tmp`;
  const fd = openSync(temp, 'wx', mode);
  try {
    try {
      fchmodSync(fd, mode);
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    rename(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temp file may already be gone; the original error matters more.
    }
    throw error;
  }
}

function saveRegistry(dataDir: string, registry: Registry): Result<void> {
  const file = registryPath(dataDir);
  try {
    mkdirSync(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    writeFileAtomic(file, `${JSON.stringify(registry, null, 2)}\n`);
    return ok(undefined);
  } catch (error) {
    return fail('REGISTRY_IO', `Cannot write project registry ${file}: ${describeError(error)}`);
  }
}

function realPathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? FALLBACK_SLUG : slug;
}

function uniqueId(name: string, taken: ReadonlySet<string>): string {
  const base = slugify(name);
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix += 1) {
    candidate = `${base}-${String(suffix)}`;
  }
  return candidate;
}

/** The registered project whose real path is `path` (itself a real path); undefined when there is none. */
export function findRegisteredProject(dataDir: string, path: string): Result<ProjectRef | undefined> {
  const loaded = loadRegistry(dataDir);
  if (!loaded.ok) {
    return loaded;
  }
  const real = realPathOrSelf(path);
  return ok(loaded.value.projects.find((project) => realPathOrSelf(project.path) === real));
}

export function listProjects(dataDir: string): Result<readonly ProjectRef[]> {
  const loaded = loadRegistry(dataDir);
  return loaded.ok ? ok(loaded.value.projects) : loaded;
}

/** Validates every registered project; an unavailable one stays listed with its reason. */
export async function validateAllProjects(dataDir: string, binaryPath: string): Promise<Result<ProjectStatus[]>> {
  const listed = listProjects(dataDir);
  return listed.ok ? ok(await validateProjects(listed.value, binaryPath)) : listed;
}

export interface AddOptions {
  readonly name?: string;
  readonly now?: () => Date;
}

/** Validates the folder first; the stored path is its real path, so symlinked duplicates are caught. */
export async function addProject(dataDir: string, binaryPath: string, path: string, options: AddOptions = {}): Promise<Result<ProjectRef>> {
  const absolute = resolve(path);
  const validated = await validateProjectPath(absolute, binaryPath);
  if (!validated.ok) {
    return validated;
  }
  const real = realPathOrSelf(absolute);
  // Loaded after the slow validation, so a concurrent add is not overwritten.
  const loaded = loadRegistry(dataDir);
  if (!loaded.ok) {
    return loaded;
  }
  const duplicate = loaded.value.projects.find((project) => realPathOrSelf(project.path) === real);
  if (duplicate !== undefined) {
    return fail('PROJECT_ALREADY_REGISTERED', `${real} is already registered as "${duplicate.name}" (id ${duplicate.id}).`);
  }
  const name = options.name === undefined || options.name.trim() === '' ? basename(real) : options.name.trim();
  const taken = new Set(loaded.value.projects.map((project) => project.id));
  const project: ProjectRef = {
    id: uniqueId(name, taken),
    path: real,
    name,
    addedAt: (options.now?.() ?? new Date()).toISOString(),
  };
  const saved = saveRegistry(dataDir, { schemaVersion: SCHEMA_VERSION, projects: [...loaded.value.projects, project] });
  return saved.ok ? ok(project) : saved;
}

export function removeProject(dataDir: string, id: string): Result<ProjectRef> {
  const loaded = loadRegistry(dataDir);
  if (!loaded.ok) {
    return loaded;
  }
  const removed = loaded.value.projects.find((project) => project.id === id);
  if (removed === undefined) {
    return fail('PROJECT_NOT_FOUND', `No registered project has the id "${id}".`);
  }
  const saved = saveRegistry(dataDir, {
    schemaVersion: SCHEMA_VERSION,
    projects: loaded.value.projects.filter((project) => project.id !== id),
  });
  return saved.ok ? ok(removed) : saved;
}
