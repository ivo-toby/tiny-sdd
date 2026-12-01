import { fail, ok, type Result } from '../result.js';
import { addProject, listProjects, removeProject, validateAllProjects, type ProjectRef, type ProjectStatus } from './registry.js';

export type ProjectCommand =
  | { readonly kind: 'add'; readonly path: string; readonly name?: string }
  | { readonly kind: 'remove'; readonly id: string }
  | { readonly kind: 'list' };

export interface ProjectCommandContext {
  readonly dataDir: string;
  /** Called only by commands that run validation. */
  readonly resolveBinaryPath: () => Promise<Result<string>>;
}

/** `json` is the single object `--json` prints (without `ok`); `text` is the human output. */
export interface ProjectCommandOutput {
  readonly json: Readonly<Record<string, unknown>>;
  readonly text: string;
}

function describe(project: ProjectRef): string {
  return `${project.id}  ${project.name}  ${project.path}`;
}

function describeStatus(project: ProjectStatus): string {
  return project.available
    ? `${describe(project)}  available`
    : `${describe(project)}  UNAVAILABLE ${project.reason.code}: ${project.reason.message}`;
}

async function runList(context: ProjectCommandContext): Promise<Result<ProjectCommandOutput>> {
  const listed = listProjects(context.dataDir);
  if (!listed.ok) {
    return listed;
  }
  if (listed.value.length === 0) {
    return ok({ json: { projects: [] }, text: 'No projects registered. Add one with "tiny-sdd-ui project add PATH".\n' });
  }
  const binary = await context.resolveBinaryPath();
  if (!binary.ok) {
    return binary;
  }
  const statuses = await validateAllProjects(context.dataDir, binary.value);
  if (!statuses.ok) {
    return statuses;
  }
  return ok({ json: { projects: statuses.value }, text: `${statuses.value.map(describeStatus).join('\n')}\n` });
}

export async function executeProjectCommand(context: ProjectCommandContext, command: ProjectCommand): Promise<Result<ProjectCommandOutput>> {
  switch (command.kind) {
    case 'add': {
      const binary = await context.resolveBinaryPath();
      if (!binary.ok) {
        return binary;
      }
      const added = await addProject(context.dataDir, binary.value, command.path, command.name === undefined ? {} : { name: command.name });
      return added.ok ? ok({ json: { project: added.value }, text: `Added ${describe(added.value)}\n` }) : added;
    }
    case 'remove': {
      const removed = removeProject(context.dataDir, command.id);
      return removed.ok ? ok({ json: { removed: removed.value }, text: `Removed ${describe(removed.value)}\n` }) : removed;
    }
    case 'list':
      return runList(context);
  }
}

const USAGE_LINE = 'Usage: tiny-sdd-ui project <add PATH [--name NAME] | remove ID | list>';

function wrongArguments(sub: string): Result<never> {
  return fail('USAGE', `Wrong arguments for "project ${sub}".`);
}

function parseTargeted(sub: 'add' | 'remove', target: string | undefined, name: string | undefined): Result<ProjectCommand> {
  if (target === undefined) {
    return wrongArguments(sub);
  }
  if (sub === 'remove') {
    return name === undefined ? ok({ kind: 'remove', id: target }) : fail('USAGE', '--name is only supported by "project add".');
  }
  return ok(name === undefined ? { kind: 'add', path: target } : { kind: 'add', path: target, name });
}

export function parseProjectCommand(args: readonly string[], name: string | undefined): Result<ProjectCommand> {
  const [sub, target, ...rest] = args;
  if (sub !== 'add' && sub !== 'remove' && sub !== 'list') {
    return fail('USAGE', USAGE_LINE);
  }
  if (rest.length > 0) {
    return wrongArguments(sub);
  }
  if (sub === 'list') {
    return target === undefined && name === undefined ? ok({ kind: 'list' }) : wrongArguments(sub);
  }
  return parseTargeted(sub, target, name);
}
