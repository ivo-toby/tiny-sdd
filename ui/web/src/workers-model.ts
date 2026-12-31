// The worker rows without a DOM: what a draft changes, which field a refusal belongs to, what the profile line says
// and how a saved change is described. Everything the page says about a profile comes from the CLI's answers.
import type { ProfileCatalogData, ProfileCatalogEntry, ProfileChoice, ProfileOptionsData, ProfileState, WorkerChange, WorkerEntry } from '../../src/api/settings-contract.js';
import type { Failure } from './api.js';
import { limitsBody, limitsDraftOf, type LimitsDraft } from './workers-limits.js';

export type WorkerType = 'pi' | 'opencode';

/** The small label of a worker type; a type this page does not know is shown as the CLI wrote it. */
export function typeLabel(type: string): string {
  if (type === 'pi') {
    return 'Pi';
  }
  return type === 'opencode' ? 'OpenCode' : type;
}

/** The text of the controls of a worker. `profile` is an explicit choice; empty means the CLI decides. `opencodeConfig` is used for an OpenCode worker only. */
export interface WorkerDraft extends LimitsDraft {
  readonly type: WorkerType;
  readonly opencodeConfig: string;
  readonly provider: string;
  readonly model: string;
  readonly profile: string;
}

export type WorkerField = 'name' | 'type' | 'opencodeConfig' | 'provider' | 'model' | 'profile' | 'timeoutMinutes' | 'maxToolCalls' | 'row';

function workerType(entry: WorkerEntry | null): WorkerType {
  return entry?.type === 'opencode' ? 'opencode' : 'pi';
}

function textOf(value: string | null | undefined): string {
  return value ?? '';
}

export function draftOf(entry: WorkerEntry | null): WorkerDraft {
  return { type: workerType(entry), opencodeConfig: textOf(entry?.opencodeConfig), provider: textOf(entry?.provider), model: textOf(entry?.model), profile: textOf(entry?.profile?.id), ...limitsDraftOf(entry) };
}

function kindBody(saved: WorkerEntry | null, draft: WorkerDraft): Record<string, string> {
  const before = draftOf(saved);
  const body: Record<string, string> = {};
  // A new Pi worker sends no type: the CLI's default is Pi, and a CLI older than --type still accepts it.
  if (draft.type !== before.type) {
    body['type'] = draft.type;
  }
  const config = draft.opencodeConfig.trim();
  if (draft.type === 'opencode' && config !== '' && (draft.type !== before.type || config !== before.opencodeConfig)) {
    body['opencodeConfig'] = config;
  }
  return body;
}

/** Only what differs from the saved worker; a new worker sends its provider and model whatever they are. */
export function buildBody(saved: WorkerEntry | null, draft: WorkerDraft): Readonly<Record<string, string | number | null>> {
  const body: Record<string, string | number | null> = { ...kindBody(saved, draft), ...limitsBody(saved, draft) };
  const before = draftOf(saved);
  for (const key of ['provider', 'model', 'profile'] as const) {
    const text = draft[key].trim();
    if (text !== '' && (saved === null || text !== before[key])) {
      body[key] = text;
    }
  }
  return body;
}

export function isChanged(saved: WorkerEntry | null, draft: WorkerDraft): boolean {
  return Object.keys(buildBody(saved, draft)).length > 0;
}

const ROW_CODES = ['WORKER_LAUNCH_RUNNING', 'WORKER_IS_DEFAULT', 'WORKER_IN_USE', 'WORKER_REFERENCED', 'WORKER_LOCAL_OVERRIDE', 'WORKER_NOT_FOUND'];
const QUOTED = /"(provider|model|profile|type|opencodeConfig)"/u;
const QUOTED_FIELDS: readonly WorkerField[] = ['provider', 'model', 'profile', 'type', 'opencodeConfig'];
const NAMED_IN_TEXT: readonly (readonly [RegExp, WorkerField])[] = [
  [/opencode[-_]?config/iu, 'opencodeConfig'],
  [/timeout/iu, 'timeoutMinutes'],
  [/tool[-_ ]?calls/iu, 'maxToolCalls'],
  [/--type/u, 'type'],
  [/worker name/u, 'name'],
  [/provider/u, 'provider'],
  [/model/u, 'model'],
];

function fieldInText(message: string): WorkerField {
  const quoted = QUOTED_FIELDS.find((field) => field === QUOTED.exec(message)?.[1]);
  return quoted ?? NAMED_IN_TEXT.find(([pattern]) => pattern.test(message))?.[1] ?? 'row';
}

/** The code the CLI printed, or the daemon's own when the CLI was not asked. */
export function refusalCode(error: Failure): string {
  return error.cli?.code ?? error.code;
}

/** The CLI's words, not ours. */
export function refusalText(error: Failure): string {
  return error.cli?.message ?? error.message;
}

/** Which field of the worker a refusal is about; a refusal that names none belongs to the row. */
export function refusalField(error: Failure): WorkerField {
  const code = refusalCode(error);
  if (code.startsWith('PROFILE_')) {
    return 'profile';
  }
  if (code === 'INVALID_TASK_ID') {
    return 'name';
  }
  if (ROW_CODES.includes(code)) {
    return 'row';
  }
  return code === 'INVALID_ARGUMENT' || code === 'INVALID_BODY' ? fieldInText(refusalText(error)) : 'row';
}

export interface ProfileLine {
  readonly state: ProfileState | 'unknown';
  readonly text: string;
  /** Several profiles fit the model: the operator picks one. */
  readonly choose: readonly ProfileChoice[];
}

const NONE_SAVED = 'No profile: this worker runs without model settings, and none are made up. A profile is made with tinysdd profiles new.';
const NONE_FOUND = 'No profile is measured on this model. The worker will run without model settings, and none are made up. A profile is made with tinysdd profiles new.';

function describeProfile(id: string, state: Exclude<ProfileState, 'absent'>, status: string | null): string {
  return state === 'measured' ? `${id}, measured (${status ?? 'baseline'})` : `${id}, proposed: no benchmark has measured it`;
}

function savedLine(saved: WorkerEntry): ProfileLine {
  const { profile } = saved;
  return profile === null ? { state: 'absent', text: NONE_SAVED, choose: [] } : { state: profile.state, text: `Profile ${describeProfile(profile.id, profile.state, profile.status)}.`, choose: [] };
}

function optionsLine(options: ProfileOptionsData, picked: string): ProfileLine {
  const [only, ...others] = options.candidates;
  if (only === undefined) {
    return { state: 'absent', text: NONE_FOUND, choose: [] };
  }
  const chosen = others.length === 0 ? only : options.candidates.find((candidate) => candidate.id === picked);
  if (chosen !== undefined) {
    return { state: chosen.state, text: `Will use profile ${describeProfile(chosen.id, chosen.state, chosen.status)}.`, choose: others.length === 0 ? [] : options.candidates };
  }
  return { state: 'unknown', text: `${String(options.candidates.length)} profiles are measured on this model. Choose the one to use.`, choose: options.candidates };
}

export interface ProfileInput {
  readonly saved: WorkerEntry | null;
  readonly draft: WorkerDraft;
  /** What the CLI listed for the draft's model, null before the answer. */
  readonly options: ProfileOptionsData | null;
  /** Every profile the page can offer, so a profile picked outside the route matches still gets a line. */
  readonly catalog?: ProfileCatalogData | null;
}

function pickedLine(entry: ProfileCatalogEntry): ProfileLine {
  return { state: entry.state, text: `Will use profile ${describeProfile(entry.id, entry.state, entry.status)}.`, choose: [] };
}

function chosenLine(picked: string, input: ProfileInput): ProfileLine {
  const entry = input.catalog?.profiles.find((candidate) => candidate.id === picked && !candidate.conflict);
  if (entry !== undefined) {
    return pickedLine(entry);
  }
  const options = input.options;
  if (options?.model === input.draft.model.trim()) {
    const line = optionsLine(options, picked);
    if (line.text.startsWith('Will use profile')) {
      return line;
    }
  }
  return { state: 'unknown', text: `Will use profile ${picked}; the CLI will check whether it fits this model.`, choose: [] };
}

function savedApplies(saved: WorkerEntry | null, model: string, picked: string): boolean {
  const savedId = saved?.profile?.id ?? '';
  if (model !== saved?.model) {
    return false;
  }
  return picked === '' || picked === savedId;
}

function autoLine(model: string, options: ProfileOptionsData | null, picked: string): ProfileLine {
  if (model === '') {
    return { state: 'unknown', text: 'Choose a model to see which profile fits it.', choose: [] };
  }
  if (options?.model !== model) {
    return { state: 'unknown', text: 'Looking for a profile for this model…', choose: [] };
  }
  return optionsLine(options, picked);
}

/** Which profile the worker will use, for the model in the draft: the saved one while the model is unchanged, else what the CLI lists. */
export function profileLine(input: ProfileInput): ProfileLine {
  const { saved, draft, options } = input;
  const model = draft.model.trim();
  const savedId = saved?.profile?.id ?? '';
  const picked = draft.profile.trim();
  if (savedApplies(saved, model, picked) && saved !== null) {
    return savedLine(saved);
  }
  if (picked !== '' && picked !== savedId) {
    return chosenLine(picked, input);
  }
  return autoLine(model, options, picked);
}

const LATER = 'It takes effect at the next worker start; a launch that is already running keeps its old settings.';

function profileSentence(change: WorkerChange): string {
  const { profile } = change;
  if (profile.id === null) {
    return 'The worker has no profile.';
  }
  return `Profile ${profile.id} (${profile.state === 'measured' ? 'measured' : 'proposed, not measured'}).`;
}

/** The sentence after a save: what happened, when it takes effect, and what the CLI warned about. */
export function savedMessage(change: WorkerChange): string {
  if (!change.created && !change.changed) {
    return `Nothing changed for ${change.worker}.`;
  }
  const head = change.created ? `Added worker ${change.worker}.` : `Saved worker ${change.worker}.`;
  return [head, LATER, profileSentence(change), ...change.warnings].join(' ');
}

export function removedMessage(name: string): string {
  return `Removed worker ${name}. A launch that already started keeps running with what it began with; none was running, or the CLI would have refused.`;
}

export function defaultMessage(name: string): string {
  return `${name} is the default worker. Tasks without a worker of their own use it from their next worker start; approvals do not change.`;
}

/** The note on a row while a launch of that worker is running; null when none is. */
export function launchNote(entry: WorkerEntry): string | null {
  const [first] = entry.launches;
  if (first === undefined) {
    return null;
  }
  const more = entry.launches.length > 1 ? ` and ${String(entry.launches.length - 1)} more` : '';
  return `A launch of this worker is running (${first.id} for task ${first.task}${more}). The CLI refuses a change or removal until it ends or you stop it.`;
}

/** Why a row cannot be edited, or null when it can. */
export function readOnlyReason(entry: WorkerEntry, supported: boolean, supportMessage: string | null): string | null {
  if (!supported) {
    return supportMessage;
  }
  return entry.source === 'config.local.json' ? 'This worker is defined in .tinysdd/config.local.json, which wins over config.json. Edit it there.' : null;
}
