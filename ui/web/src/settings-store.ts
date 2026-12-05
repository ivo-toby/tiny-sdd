import type { PiModelsData } from '../../src/api/contract.js';
import type { ProjectSettingsData, SettingsData } from '../../src/api/settings-contract.js';
import type { Failure } from './api.js';
import type { Scope } from './settings-model.js';

/** What the settings views show. A `version` rises when the saved data changed, so a view rebuilds its form then and at no other time. */
export interface SettingsStore {
  global: SettingsData | null;
  globalError: Failure | null;
  globalVersion: number;
  project: ProjectSettingsData | null;
  projectFor: string | null;
  projectError: Failure | null;
  projectVersion: number;
  /** Pi's providers and models; null while loading or when the list cannot be read. */
  pi: PiModelsData | null;
  piLoaded: boolean;
  /** The list was asked for and the answer is in (or it failed): forms are built only then, so they never start without it. */
  piReady: boolean;
  /** A form with unsaved changes is never reloaded from the daemon. */
  dirty: Record<Scope, boolean>;
}

export const settings: SettingsStore = {
  global: null,
  globalError: null,
  globalVersion: 0,
  project: null,
  projectFor: null,
  projectError: null,
  projectVersion: 0,
  pi: null,
  piLoaded: false,
  piReady: false,
  dirty: { global: false, project: false },
};
