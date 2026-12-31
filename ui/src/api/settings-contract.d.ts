// The wire shapes of the settings routes (#253), shared by the daemon and the page.
// A declaration file, imported with `import type` only.
// The access key and the values of environment variables never appear in it; `envPassthrough` is names only.

/** `live`: the next conversation or review uses a saved value. `restart`: the running daemon keeps its old value until it restarts. */
export type SettingApply = 'live' | 'restart';

/** Which agent runs a role: Pi (default) or the Claude Agent SDK. */
export type AgentKind = 'pi' | 'claude';

export interface ControllerSettings {
  readonly agent?: AgentKind | undefined;
  readonly piBin?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
  readonly skillPath?: string | undefined;
  /** Names of environment variables handed to the agent process. */
  readonly envPassthrough?: readonly string[] | undefined;
  /** Names of MCP servers from Pi's own `mcp.json` that the controller model may use. */
  readonly mcpServers?: readonly string[] | undefined;
  readonly idleMinutes?: number | undefined;
  readonly maxProcesses?: number | undefined;
}

export interface ReviewerSettings {
  readonly agent?: AgentKind | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
  readonly piBin?: string | undefined;
  /** Names of environment variables handed to the reviewer process. */
  readonly envPassthrough?: readonly string[] | undefined;
  readonly timeoutMinutes?: number | undefined;
}

export interface ReviewSettings {
  readonly enabled?: boolean | undefined;
  readonly threshold?: 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | undefined;
  readonly maxRounds?: number | undefined;
  /** The most questions an interview asks (#259). */
  readonly maxQuestions?: number | undefined;
  readonly autoAccept?: boolean | undefined;
  readonly operator?: string | undefined;
}

/** What a project may override of the controller and of the reviewer. */
export interface ModelOverride {
  readonly agent?: AgentKind | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
}

/** `GET /api/settings` and the answer of `PUT /api/settings`. A key that is not in the file is absent (`projectRoots` is null then). */
export interface SettingsData {
  readonly host: string;
  readonly port: number;
  /** The configured folders, or null when the key is not set. */
  readonly projectRoots: readonly string[] | null;
  /** The folders in force: the configured ones, else the home directory. */
  readonly effectiveProjectRoots: readonly string[];
  readonly controller: ControllerSettings;
  readonly reviewer: ReviewerSettings;
  readonly review: ReviewSettings;
  /** The reviewer for briefs, designs and slice plans (#257). Same keys as `reviewer`; there is no fallback to `reviewer`. */
  readonly documentReviewer: ReviewerSettings;
  /** What a key that is not set means. */
  readonly defaults: {
    readonly controller: { readonly piBin: string; readonly idleMinutes: number; readonly maxProcesses: number };
    readonly reviewer: { readonly piBin: string; readonly timeoutMinutes: number };
    readonly documentReviewer: { readonly piBin: string; readonly timeoutMinutes: number };
    readonly review: { readonly enabled: boolean; readonly threshold: string; readonly maxRounds: number; readonly maxQuestions: number; readonly autoAccept: boolean };
  };
  /** Per setting, `section.key` or the top-level key: whether a saved value applies live or needs a restart. */
  readonly apply: Readonly<Record<string, SettingApply>>;
  /** The `restart` settings whose saved value differs from the one the running daemon uses. */
  readonly restartPending: readonly string[];
}

export interface EffectiveModel {
  readonly agent: AgentKind;
  readonly provider: string | null;
  readonly model: string | null;
  readonly thinking: string | null;
}

export interface EffectiveReviewSettings {
  readonly enabled: boolean;
  readonly threshold: string;
  readonly maxRounds: number;
  readonly autoAccept: boolean;
  readonly operator: string | null;
}

export interface ProjectWorkerSettings {
  readonly name: string;
  readonly provider: string;
  readonly model: string;
}

/** `GET /api/projects/:id/settings` and the answer of its `PUT`. An override that is not set is null: the project follows the default. */
export interface ProjectSettingsData {
  readonly id: string;
  readonly name: string;
  readonly overrides: {
    readonly controller: ModelOverride | null;
    readonly reviewer: ModelOverride | null;
    readonly review: ReviewSettings | null;
    readonly documentReviewer: ModelOverride | null;
  };
  /** The override merged over the daemon default. */
  readonly effective: {
    readonly controller: EffectiveModel;
    readonly reviewer: EffectiveModel;
    readonly documentReviewer: EffectiveModel;
    readonly review: EffectiveReviewSettings;
  };
  /** False when the project cannot be read now; then `workers` is empty. */
  readonly available: boolean;
  /** Read only: the workers of the project's TinySDD config. */
  readonly workers: readonly ProjectWorkerSettings[];
}

// The workers of one project (#264): `GET /api/projects/:id/workers` and the routes that change them.
// Every value is what the tinysdd CLI printed; the daemon never writes `.tinysdd`.

/** `measured`: the profile has a baseline run. `proposed`: it exists but nothing measured it. `absent`: the worker has none. */
export type ProfileState = 'measured' | 'proposed' | 'absent';

/** The profile a worker runs with. */
export interface WorkerProfile {
  readonly id: string;
  /** The profile's own status as the CLI reports it: `proposed`, `baseline`, `tested-improved` or `tested-inconclusive`; null when it has none. */
  readonly status: string | null;
  readonly state: Exclude<ProfileState, 'absent'>;
}

export interface WorkerLaunch {
  readonly id: string;
  readonly task: string;
}

/** Where an effective run limit comes from: the worker's own `limits`, its profile, or the built-in default. */
export type LimitSource = 'worker' | 'profile' | 'default';

export interface WorkerLimit {
  /** What applies now, as `config show` reports it; null when the CLI did not say. */
  readonly value: number | null;
  readonly source: LimitSource;
}

/** The run limits of a worker: the time one run may take (milliseconds) and the tool calls it may make. */
export interface WorkerLimits {
  readonly timeoutMs: WorkerLimit;
  readonly maxToolCalls: WorkerLimit;
}

export interface WorkerEntry {
  readonly name: string;
  /** `pi` or `opencode`. */
  readonly type: string;
  readonly provider: string;
  readonly model: string;
  /** The absolute path of the OpenCode config file; null for a Pi worker. */
  readonly opencodeConfig: string | null;
  /** Null when the worker has none: it runs without model settings. */
  readonly profile: WorkerProfile | null;
  readonly limits: WorkerLimits;
  readonly isDefault: boolean;
  /** `config.local.json` wins over `config.json`; such a worker cannot be changed from here. */
  readonly source: 'config.json' | 'config.local.json';
  /** Launches of this worker that are starting, running or stopping now: while one exists the CLI refuses a change or removal. */
  readonly launches: readonly WorkerLaunch[];
}

export interface WorkerSupport {
  /** False when the tinysdd CLI lacks `worker set`, `worker remove` or `worker default`: the page then shows the workers read only. */
  readonly ok: boolean;
  /** The one sentence that says what to upgrade; null when ok. */
  readonly message: string | null;
  readonly missing: readonly string[];
  /** False when `worker set` of the CLI has no `--timeout-ms` and `--max-tool-calls`: the page then shows the run limits but cannot change them. */
  readonly limits: boolean;
  /** One sentence that says why the limits cannot be changed; null when they can. */
  readonly limitsMessage: string | null;
}

export interface WorkersData {
  readonly support: WorkerSupport;
  readonly defaultWorker: string | null;
  readonly workers: readonly WorkerEntry[];
}

/** A profile measured on the route of a model: what `tinysdd models --route` lists. */
export interface ProfileChoice {
  readonly id: string;
  readonly status: string | null;
  readonly state: Exclude<ProfileState, 'absent'>;
  /** The newest whole-suite pass@1, when the profile has one. */
  readonly pass1: number | null;
}

/** `GET /api/projects/:id/workers/profiles?model=ID`: what `worker set` would find for the model. One candidate is used, several need a choice, none leaves the worker without a profile. */
export interface ProfileOptionsData {
  readonly model: string;
  readonly candidates: readonly ProfileChoice[];
  /** The CLI's own warnings, for example that no registry is installed. */
  readonly warnings: readonly string[];
}


/** One profile of the catalog the Settings page lists: from the local CLI or from the GitHub repository. */
export interface ProfileCatalogEntry {
  readonly id: string;
  readonly status: string | null;
  readonly state: Exclude<ProfileState, 'absent'>;
  /** The model route the profile is measured on; null when it names none. */
  readonly route: string | null;
  readonly location: string;
  /** `github` for a repository profile not installed locally; `bundled` or `local` for one the CLI can already see. */
  readonly source: 'github' | 'bundled' | 'local';
  /** True when the CLI found the same id with different content; such a profile cannot be selected. */
  readonly conflict: boolean;
  readonly contextWindow: number | null;
  readonly parallel: number | null;
  readonly maxTokens: number | null;
  readonly timeoutMs: number | null;
  readonly thinking: string | null;
  readonly reasoning: boolean | null;
}

/** `GET /api/projects/:id/profiles`: the profiles the page can offer, local ones first. */
export interface ProfileCatalogData {
  readonly profiles: readonly ProfileCatalogEntry[];
  readonly remote: {
    /** True when the GitHub profile list was read. A failed read leaves the local list usable. */
    readonly reachable: boolean;
    /** The one sentence that says why the remote list is missing; null when there is nothing to warn about. */
    readonly message: string | null;
  };
}

/** `POST /api/projects/:id/profiles`: a new local profile; defaults are filled by the page. */
export interface ProfileCreateRequest {
  readonly route: string;
  readonly id?: string;
  readonly contextWindow?: number;
  readonly parallel?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly thinking?: string;
  readonly reasoning?: boolean;
  readonly thinkingFormat?: string;
  readonly supportsDeveloperRole?: boolean;
  readonly thinkingTokenBudgetField?: string;
  readonly thinkingBudgets?: {
    readonly minimal?: number;
    readonly low?: number;
    readonly medium?: number;
    readonly high?: number;
  };
}

/** The answer of `POST /api/projects/:id/profiles`. */
export interface ProfileCreatedData {
  readonly id: string;
  readonly path: string;
  readonly catalog: ProfileCatalogData;
}

/** What `worker set` did, as it printed it. */
export interface WorkerChange {
  readonly worker: string;
  readonly created: boolean;
  readonly changed: boolean;
  readonly profile: {
    readonly selectedBy: string;
    readonly id: string | null;
    readonly status: string | null;
    readonly state: ProfileState;
    /** The profile the worker had before, when it differs from the new one. */
    readonly previous: string | null;
  };
  readonly warnings: readonly string[];
}

/** The answer of `PUT /api/projects/:id/workers/:name`. */
export interface WorkerSetData {
  readonly change: WorkerChange;
  readonly workers: WorkersData;
}

/** The answer of `POST /api/projects/:id/workers/:name/remove` and `POST /api/projects/:id/default-worker`. */
export interface WorkerEditData {
  readonly worker: string;
  readonly workers: WorkersData;
}

/**
 * `GET /api/projects/:id/workers/opencode-models?path=ABSOLUTE`: the provider names and model names of one OpenCode config file.
 * Names only: no key, URL, header or any other value of the file is ever sent.
 */
export interface OpenCodeModelsData {
  readonly providers: readonly { readonly id: string; readonly models: readonly string[] }[];
  /** Providers of the file the worker cannot use (only openai-compatible providers run), left out of the list. */
  readonly skipped: number;
  /** One plain sentence that says why no names could be listed (the file is missing, is not JSON, ...); null when the names are listed. */
  readonly unavailable: string | null;
}
