// The settings form without a DOM: what each field is, how a draft turns into the smallest patch the daemon accepts,
// how a refusal finds its field, and how a saved change is described (live or needs a restart).
import type { ProjectSettingsData, SettingApply, SettingsData } from '../../src/api/settings-contract.js';

export type Scope = 'global' | 'project';
export type FieldKind = 'text' | 'number' | 'bool' | 'enum' | 'list';
export type Section = 'controller' | 'reviewer' | 'documentReviewer' | 'review' | 'daemon';

export interface FieldDef {
  /** `section.key`, or `host`, `port`, `projectRoots`. */
  readonly id: string;
  readonly section: Section;
  /** The key inside the section of the request; the id itself for the daemon fields. */
  readonly key: string;
  readonly kind: FieldKind;
  readonly label: string;
  /** A project may override it. */
  readonly project: boolean;
}

function model(section: 'controller' | 'reviewer' | 'documentReviewer', label: string): FieldDef[] {
  return [
    { id: `${section}.agent`, section, key: 'agent', kind: 'enum', label: `${label} agent`, project: true },
    { id: `${section}.provider`, section, key: 'provider', kind: 'text', label: `${label} provider`, project: true },
    { id: `${section}.model`, section, key: 'model', kind: 'text', label: `${label} model`, project: true },
    { id: `${section}.thinking`, section, key: 'thinking', kind: 'enum', label: `${label} thinking`, project: true },
  ];
}

export const AGENTS = ['pi', 'claude'] as const;
export const DEFAULT_AGENT = 'pi';
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const THRESHOLDS = ['P0', 'P1', 'P2', 'P3', 'P4'] as const;

export const FIELDS: readonly FieldDef[] = [
  ...model('controller', 'Controller'),
  ...model('reviewer', 'Reviewer'),
  ...model('documentReviewer', 'Reviewer for specs and plans'),
  { id: 'review.enabled', section: 'review', key: 'enabled', kind: 'bool', label: 'Review loop after every worker run', project: true },
  { id: 'review.threshold', section: 'review', key: 'threshold', kind: 'enum', label: 'Review threshold', project: true },
  { id: 'review.maxRounds', section: 'review', key: 'maxRounds', kind: 'number', label: 'Most review rounds', project: true },
  { id: 'review.maxQuestions', section: 'review', key: 'maxQuestions', kind: 'number', label: 'Most interview questions', project: true },
  { id: 'review.operator', section: 'review', key: 'operator', kind: 'text', label: 'Operator name', project: true },
  { id: 'review.autoAccept', section: 'review', key: 'autoAccept', kind: 'bool', label: 'Accept without me', project: true },
  { id: 'host', section: 'daemon', key: 'host', kind: 'text', label: 'Host', project: false },
  { id: 'port', section: 'daemon', key: 'port', kind: 'number', label: 'Port', project: false },
  { id: 'projectRoots', section: 'daemon', key: 'projectRoots', kind: 'list', label: 'Folders that may hold projects', project: false },
  { id: 'controller.envPassthrough', section: 'controller', key: 'envPassthrough', kind: 'list', label: 'Environment variables for the controller', project: false },
  { id: 'reviewer.envPassthrough', section: 'reviewer', key: 'envPassthrough', kind: 'list', label: 'Environment variables for the reviewer', project: false },
  { id: 'documentReviewer.envPassthrough', section: 'documentReviewer', key: 'envPassthrough', kind: 'list', label: 'Environment variables for the reviewer for specs and plans', project: false },
];

export function fieldsOf(scope: Scope): readonly FieldDef[] {
  return scope === 'global' ? FIELDS : FIELDS.filter((field) => field.project);
}

export function fieldDef(id: string): FieldDef | undefined {
  return FIELDS.find((field) => field.id === id);
}

/** The text of every field of one scope. A bool is `true`, `false` or `` (follows the default); a list is one name or folder per line. */
export type Draft = Readonly<Record<string, string>>;

export function listText(values: readonly string[] | null | undefined): string {
  return (values ?? []).join('\n');
}

/** Names and folders are separated by a line break, a comma or a space (a folder with a space in its name is not supported here). */
export function parseList(text: string, separator: RegExp): string[] {
  return text.split(separator).map((part) => part.trim()).filter((part) => part !== '');
}

const NAME_SEPARATOR = /[\s,]+/u;
const FOLDER_SEPARATOR = /\r?\n/u;

function textOf(value: string | number | boolean | undefined): string {
  return value === undefined ? '' : String(value);
}

function valueIn(section: object | null | undefined, key: string): string {
  const value: unknown = section === null || section === undefined ? undefined : Reflect.get(section, key);
  if (Array.isArray(value)) {
    return listText(value.filter((item): item is string => typeof item === 'string'));
  }
  return stringOrNull(value) ?? '';
}

function namesText(names: readonly string[] | undefined): string {
  return (names ?? []).join(', ');
}

/** What the daemon file holds now. A bool and the threshold show the value in force, so switching one back and forth is no change. */
export function globalDraft(data: SettingsData): Draft {
  const draft: Record<string, string> = {};
  const daemon: Readonly<Record<string, string>> = { host: data.host, port: String(data.port), projectRoots: listText(data.projectRoots) };
  for (const field of FIELDS) {
    if (field.section === 'daemon') {
      draft[field.id] = daemon[field.id] ?? '';
    } else {
      draft[field.id] = valueIn(data[field.section], field.key);
    }
  }
  draft['controller.envPassthrough'] = namesText(data.controller.envPassthrough);
  draft['reviewer.envPassthrough'] = namesText(data.reviewer.envPassthrough);
  draft['documentReviewer.envPassthrough'] = namesText(data.documentReviewer.envPassthrough);
  for (const section of ['controller', 'reviewer', 'documentReviewer'] as const) {
    draft[`${section}.agent`] = data[section].agent ?? DEFAULT_AGENT;
  }
  draft['review.enabled'] = textOf(data.review.enabled ?? data.defaults.review.enabled);
  draft['review.autoAccept'] = textOf(data.review.autoAccept ?? data.defaults.review.autoAccept);
  draft['review.threshold'] = data.review.threshold ?? data.defaults.review.threshold;
  return draft;
}

/** What the project overrides now; a field it does not override is empty (it follows the default). */
export function projectDraft(data: ProjectSettingsData): Draft {
  const draft: Record<string, string> = {};
  for (const field of fieldsOf('project')) {
    draft[field.id] = valueIn(field.section === 'daemon' ? undefined : data.overrides[field.section], field.key);
  }
  return draft;
}

function coerceNumber(text: string): number | string | null {
  if (text === '') {
    return null;
  }
  return /^-?\d+(?:\.\d+)?$/u.test(text) ? Number(text) : text;
}

function coerceList(field: FieldDef, text: string): string[] | null {
  const items = parseList(text, field.id === 'projectRoots' ? FOLDER_SEPARATOR : NAME_SEPARATOR);
  return items.length === 0 ? null : items;
}

function coerceBool(text: string): boolean | null {
  return text === '' ? null : text === 'true';
}

/** The JSON value of a field's text; `null` for an empty one, which removes the key. */
function coerce(field: FieldDef, text: string): unknown {
  const trimmed = text.trim();
  if (field.kind === 'list') {
    return coerceList(field, text);
  }
  if (field.kind === 'number') {
    return coerceNumber(trimmed);
  }
  if (field.kind === 'bool') {
    return coerceBool(trimmed);
  }
  return trimmed === '' ? null : trimmed;
}

export interface Patch {
  /** The request body: only sections with a changed field, and in them only the changed keys. */
  readonly body: Readonly<Record<string, unknown>>;
  /** The ids of the changed fields, in form order. */
  readonly changed: readonly string[];
}

/** Host and port are required: emptying one is sent as the text it is, so the daemon says what is wrong. */
function sendable(field: FieldDef, text: string): unknown {
  const value = coerce(field, text);
  return value === null && (field.id === 'host' || field.id === 'port') ? text : value;
}

/** Only what differs from `saved` goes into the patch; an emptied field is `null`, which removes the key (the project follows the default again). */
export function buildPatch(scope: Scope, saved: Draft, draft: Draft): Patch {
  const body: Record<string, unknown> = {};
  const changed: string[] = [];
  for (const field of fieldsOf(scope)) {
    const before = saved[field.id] ?? '';
    const after = draft[field.id] ?? '';
    if (before === after || (field.kind === 'list' && coerceKey(field, before) === coerceKey(field, after))) {
      continue;
    }
    changed.push(field.id);
    const value = sendable(field, after);
    if (field.section === 'daemon') {
      body[field.key] = value;
    } else {
      const section = body[field.section];
      body[field.section] = { ...(isPlain(section) ? section : {}), [field.key]: value };
    }
  }
  return { body, changed };
}

function coerceKey(field: FieldDef, text: string): string {
  return JSON.stringify(coerce(field, text));
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isDirty(scope: Scope, saved: Draft, draft: Draft): boolean {
  return buildPatch(scope, saved, draft).changed.length > 0;
}

export interface ErrorTarget {
  /** The field the message names, when it names one. */
  readonly field: string | null;
  /** The section of the code; the message is shown there when no field is named. */
  readonly section: Section | null;
}

const SECTION_OF_CODE: Readonly<Record<string, Section>> = {
  SETTINGS_CONTROLLER_INVALID: 'controller',
  SETTINGS_REVIEWER_INVALID: 'reviewer',
  SETTINGS_DOCUMENT_REVIEWER_INVALID: 'documentReviewer',
  SETTINGS_REVIEW_INVALID: 'review',
  SETTINGS_PROJECT_ROOTS_INVALID: 'daemon',
  SETTINGS_HOST_INVALID: 'daemon',
  SETTINGS_PORT_INVALID: 'daemon',
};
const FIELD_OF_CODE: Readonly<Record<string, string>> = { SETTINGS_PROJECT_ROOTS_INVALID: 'projectRoots', SETTINGS_HOST_INVALID: 'host', SETTINGS_PORT_INVALID: 'port' };
const QUOTED_KEY = /"([A-Za-z]+)\.([A-Za-z]+)"/u;

/** Which field a `SETTINGS_*` refusal is about: the code names the section, the quoted `"section.key"` in the message names the key. */
export function errorTarget(code: string, message: string): ErrorTarget {
  const section = SECTION_OF_CODE[code] ?? null;
  const direct = FIELD_OF_CODE[code];
  if (direct !== undefined) {
    return { field: direct, section };
  }
  const quoted = QUOTED_KEY.exec(message);
  const id = quoted === null ? undefined : `${quoted[1] ?? ''}.${quoted[2] ?? ''}`;
  const known = id === undefined ? undefined : fieldDef(id);
  return { field: known?.id ?? null, section };
}

export interface Applied {
  readonly live: readonly string[];
  readonly restart: readonly string[];
}

/** Sorts the changed fields into the ones the running daemon uses at once and the ones that wait for a restart. A project override is always live. */
export function appliedOf(scope: Scope, changed: readonly string[], apply: Readonly<Record<string, SettingApply>>): Applied {
  const restart = scope === 'global' ? changed.filter((id) => apply[id] === 'restart') : [];
  return { live: changed.filter((id) => !restart.includes(id)), restart };
}

export function labelOf(id: string): string {
  return fieldDef(id)?.label ?? id;
}

function names(ids: readonly string[]): string {
  return ids.map(labelOf).join(', ');
}

/** The sentence after a save: which changes are live and which wait for a restart. */
export function confirmation(applied: Applied): string {
  const parts: string[] = [];
  if (applied.live.length > 0) {
    parts.push(`Live now (the next conversation or review uses it): ${names(applied.live)}.`);
  }
  if (applied.restart.length > 0) {
    parts.push(`Needs a restart of the daemon: ${names(applied.restart)}.`);
  }
  return `Saved. ${parts.join(' ')}`.trim();
}

/** The notice for settings saved but not in use yet. */
export function restartNotice(restartPending: readonly string[]): string | null {
  if (restartPending.length === 0) {
    return null;
  }
  return `Saved but not in use yet, the daemon keeps its old value until it restarts: ${restartPending.map(labelOf).join(', ')}.`;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;
}

/** The default a project follows for a field, as the global settings stand; null when there is none. */
export function defaultFor(id: string, global: SettingsData): string | null {
  const field = fieldDef(id);
  if (field === undefined || field.section === 'daemon') {
    return null;
  }
  const saved: Readonly<Record<string, unknown>> = { ...global[field.section] };
  if (field.key === 'agent') {
    return stringOrNull(saved['agent']) ?? DEFAULT_AGENT;
  }
  if (field.section !== 'review') {
    return stringOrNull(saved[field.key]);
  }
  const fallback: Readonly<Record<string, unknown>> = { ...global.defaults.review };
  return stringOrNull(saved[field.key] ?? fallback[field.key]);
}

const ON_OFF: Readonly<Record<string, string>> = { true: 'on', false: 'off' };

/** A bool shown as words. */
export function onOff(text: string | null): string {
  return ON_OFF[text ?? ''] ?? text ?? 'not set';
}
