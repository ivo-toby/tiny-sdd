// The wire shapes of the settings routes (#253), shared by the daemon and the page.
// A declaration file, imported with `import type` only.
// The access key and the values of environment variables never appear in it; `envPassthrough` is names only.

/** `live`: the next conversation or review uses a saved value. `restart`: the running daemon keeps its old value until it restarts. */
export type SettingApply = 'live' | 'restart';

export interface ControllerSettings {
  readonly piBin?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly thinking?: string | undefined;
  readonly skillPath?: string | undefined;
  /** Names of environment variables handed to the agent process. */
  readonly envPassthrough?: readonly string[] | undefined;
  readonly idleMinutes?: number | undefined;
  readonly maxProcesses?: number | undefined;
}

export interface ReviewerSettings {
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
