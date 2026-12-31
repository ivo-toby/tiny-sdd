import { fail, type Result } from '../result.js';
import type { ProfileChoice, ProfileCreateRequest, WorkerChange, WorkerProfile } from '../api/settings-contract.js';
import { parseChangeHelp } from './parse-change.js';
import { parseFlagHelp, parseRouteProfiles, parseSelectedProfile, parseWorkerAck, parseWorkerChange, parseWorkerConfig, type WorkerConfig } from './parse-worker.js';
import { parseProfileCatalog, parseProfileCreated, profileNewArgs, type LocalProfileCatalog, type ProfileCreated } from './parse-profile.js';

/** What `worker set` is asked: only the keys the operator changed. */
export interface WorkerSetRequest {
  readonly name: string;
  readonly type?: 'pi' | 'opencode';
  readonly opencodeConfig?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly profile?: string;
  /** Milliseconds, or `default` to remove the worker's own value. */
  readonly timeoutMs?: number | 'default';
  readonly maxToolCalls?: number | 'default';
}

export interface RouteProfiles {
  readonly candidates: readonly ProfileChoice[];
  readonly warnings: readonly string[];
}

export interface WorkerCommands {
  /** The subcommands `tinysdd worker --help` lists. */
  workerCommands(projectPath: string): Promise<Result<readonly string[]>>;
  /** The flags `tinysdd worker set --help` lists, for example `--timeout-ms`. */
  workerSetFlags(projectPath: string): Promise<Result<readonly string[]>>;
  /** `config show`: the workers, the default and where each is defined. */
  workerConfig(projectPath: string): Promise<Result<WorkerConfig>>;
  /** `config show --worker NAME`: the profile the worker resolves to, null for none. */
  workerProfile(projectPath: string, name: string): Promise<Result<WorkerProfile | null>>;
  /** `models --route=ID`: the profiles measured on exactly this model. */
  routeProfiles(projectPath: string, route: string): Promise<Result<RouteProfiles>>;
  workerSet(projectPath: string, request: WorkerSetRequest): Promise<Result<WorkerChange>>;
  workerRemove(projectPath: string, name: string): Promise<Result<string>>;
  workerDefault(projectPath: string, name: string): Promise<Result<string>>;
  /** `models`: every profile the CLI can see, with the settings the profile picker shows. */
  profileCatalog(projectPath: string): Promise<Result<LocalProfileCatalog>>;
  /** `profiles new`: writes a configuration-only profile to the user's profile directory. */
  profilesNew(projectPath: string, request: ProfileCreateRequest): Promise<Result<ProfileCreated>>;
  /** `profiles import --file`: writes a full profile JSON file after the CLI's validation. */
  profilesImport(projectPath: string, file: string): Promise<Result<ProfileCreated>>;
}

type Typed = <T>(projectPath: string, args: readonly string[], parse: (data: unknown) => Result<T>) => Promise<Result<T>>;

function setArgs(request: WorkerSetRequest): string[] {
  return [
    'worker',
    'set',
    `--worker=${request.name}`,
    ...(request.type === undefined ? [] : [`--type=${request.type}`]),
    ...(request.opencodeConfig === undefined ? [] : [`--opencode-config=${request.opencodeConfig}`]),
    ...(request.provider === undefined ? [] : [`--provider=${request.provider}`]),
    ...(request.model === undefined ? [] : [`--model=${request.model}`]),
    ...(request.profile === undefined ? [] : [`--profile=${request.profile}`]),
    ...(request.timeoutMs === undefined ? [] : [`--timeout-ms=${String(request.timeoutMs)}`]),
    ...(request.maxToolCalls === undefined ? [] : [`--max-tool-calls=${String(request.maxToolCalls)}`]),
  ];
}

/** The `tinysdd worker set|remove|default` commands (#264). Values go as `--flag=value`, so a value that starts with `-` is never taken for a flag. */
export function workerCommands(typed: Typed): WorkerCommands {
  return {
    workerCommands: (projectPath) => typed(projectPath, ['worker', '--help'], parseChangeHelp),
    workerSetFlags: (projectPath) => typed(projectPath, ['worker', 'set', '--help'], parseFlagHelp),
    workerConfig: (projectPath) => typed(projectPath, ['config', 'show'], parseWorkerConfig),
    workerProfile: (projectPath, name) => typed(projectPath, ['config', 'show', `--worker=${name}`], parseSelectedProfile),
    routeProfiles: (projectPath, route) =>
      route === '' ? Promise.resolve(fail('INVALID_QUERY', 'A model id is needed.')) : typed(projectPath, ['models', `--route=${route}`], parseRouteProfiles),
    workerSet: (projectPath, request) => typed(projectPath, setArgs(request), parseWorkerChange),
    workerRemove: (projectPath, name) => typed(projectPath, ['worker', 'remove', `--worker=${name}`], parseWorkerAck),
    workerDefault: (projectPath, name) => typed(projectPath, ['worker', 'default', `--worker=${name}`], parseWorkerAck),
    profileCatalog: (projectPath) => typed(projectPath, ['models'], parseProfileCatalog),
    profilesNew: (projectPath, request) => typed(projectPath, profileNewArgs(request), parseProfileCreated),
    profilesImport: (projectPath, file) => typed(projectPath, ['profiles', 'import', `--file=${file}`], parseProfileCreated),
  };
}
