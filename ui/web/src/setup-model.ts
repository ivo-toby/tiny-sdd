import type { Failure } from './api.js';
import type { SetupInspection, SetupProfile, SetupState } from '../../src/api/contract.js';
import { shellQuote } from './format.js';

const PERCENT = 100;

/** The profiles `tinysdd models` lists whose route is exactly this model id. */
export function profilesForModel(profiles: readonly SetupProfile[], model: string): SetupProfile[] {
  return model === '' ? [] : profiles.filter((profile) => profile.route === model);
}

/** The model ids that contain `query`, ignoring case; the order of the list is kept. */
export function filterModels(models: readonly string[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  return needle === '' ? [...models] : models.filter((model) => model.toLowerCase().includes(needle));
}

/** The command that makes a profile for a model, for the page to show when none matches. */
export function newProfileCommand(model: string): string {
  return `tinysdd profiles new --route ${shellQuote(model)}`;
}

/** One line for the profile list: id, status and the headline pass rate when the profile has one. */
export function profileLabel(profile: SetupProfile): string {
  const facts = [profile.status, profile.pass1 === null ? null : `pass@1 ${String(Math.round(profile.pass1 * PERCENT))}%`].filter((fact): fact is string => fact !== null);
  return facts.length === 0 ? profile.id : `${profile.id} (${facts.join(', ')})`;
}

/** What went wrong in one sentence; the CLI's own words and code when it refused. */
export function describeFailure(error: Failure): string {
  return error.cli === undefined ? error.message : `${error.cli.message} (${error.cli.code})`;
}

export const STEPS = ['Path', 'Check', 'Prepare', 'Register'] as const;

const STEP_OF: Readonly<Record<SetupState, number>> = {
  outside_roots: 1,
  not_a_directory: 1,
  config_invalid: 1,
  missing: 2,
  no_git: 2,
  not_initialised: 2,
  ready: 3,
  registered: 3,
};

/** The index in STEPS the operator is at; 0 before the folder is checked. */
export function stepOf(inspection: SetupInspection | null): number {
  return inspection === null ? 0 : STEP_OF[inspection.state];
}

export type Tone = 'bad' | 'neutral' | 'ok';

export function toneOf(state: SetupState): Tone {
  switch (state) {
    case 'outside_roots':
    case 'not_a_directory':
    case 'config_invalid':
      return 'bad';
    case 'ready':
    case 'registered':
      return 'ok';
    case 'missing':
    case 'no_git':
    case 'not_initialised':
      return 'neutral';
  }
}
