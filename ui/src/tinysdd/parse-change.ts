import { fail, isRecord, ok, type Result } from '../result.js';
import { DOC_NAMES, DOC_STATES, type Approvable, type ChangeApproval, type ChangeCreated, type ChangeDocument, type ChangeFile, type ChangeListDocument, type ChangeListEntry, type ChangeRegistered, type ChangeSkip, type ChangeStatus, type DocName, type DocState } from './change-types.js';
import { checkSchemaVersion, createReader, finish, type Json, type Reader } from './reader.js';

function stateOf(reader: Reader, source: Json, path: string): DocState {
  const value = reader.str(source, path, 'state');
  const known = DOC_STATES.find((state) => state === value);
  if (known === undefined) {
    reader.problems.push(`${path}.state must be one of ${DOC_STATES.join(', ')}, got ${JSON.stringify(value)}`);
    return 'missing';
  }
  return known;
}

function digestOf(reader: Reader, source: Json, path: string): string | null {
  return reader.optStr(source, path, 'digest');
}

function approvalOf(reader: Reader, value: unknown, path: string): ChangeApproval | null {
  if (value === null || value === undefined) {
    return null;
  }
  const source = reader.object(value, path);
  return { by: reader.str(source, path, 'by'), at: reader.str(source, path, 'at'), digest: reader.str(source, path, 'digest') };
}

function skipOf(reader: Reader, value: unknown, path: string): ChangeSkip | null {
  if (value === null || value === undefined) {
    return null;
  }
  const source = reader.object(value, path);
  return { by: reader.str(source, path, 'by'), at: reader.str(source, path, 'at'), reason: reader.str(source, path, 'reason') };
}

function approvableOf(reader: Reader, value: unknown, path: string): Approvable | null {
  if (value === null || value === undefined) {
    return null;
  }
  const source = reader.object(value, path);
  return reader.bool(source, path, 'ok') ? { ok: true } : { ok: false, code: reader.str(source, path, 'code'), message: reader.str(source, path, 'message') };
}

function filesOf(reader: Reader, source: Json, path: string): ChangeFile[] {
  return reader.list(source, path, 'files').map((item, index) => {
    const file = reader.object(item, `${path}.files[${String(index)}]`);
    const where = `${path}.files[${String(index)}]`;
    return { path: reader.str(file, where, 'path'), bytes: reader.num(file, where, 'bytes'), sha256: reader.str(file, where, 'sha256') };
  });
}

function documentOf(reader: Reader, doc: DocName, value: unknown): ChangeDocument {
  const path = `data.documents.${doc}`;
  const source = reader.object(value, path);
  return {
    doc,
    state: stateOf(reader, source, path),
    digest: digestOf(reader, source, path),
    files: filesOf(reader, source, path),
    approval: approvalOf(reader, source['approval'], `${path}.approval`),
    skip: skipOf(reader, source['skip'], `${path}.skip`),
    approvable: approvableOf(reader, source['approvable'], `${path}.approvable`),
  };
}

const ACCEPTANCE_PATH = 'data.acceptance';
const REGISTRATION_PATH = 'data.registration';

function acceptanceOf(reader: Reader, value: unknown): ChangeStatus['acceptance'] {
  if (value === null || value === undefined) {
    return null;
  }
  const source = reader.object(value, ACCEPTANCE_PATH);
  return { by: reader.str(source, ACCEPTANCE_PATH, 'by'), at: reader.str(source, ACCEPTANCE_PATH, 'at') };
}

/** `change status --id`. */
export function parseChangeStatus(data: unknown): Result<ChangeStatus> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const version = checkSchemaVersion(source, 'schemaVersion', 'data');
  if (!version.ok) {
    return version;
  }
  const documents = reader.object(source['documents'], 'data.documents');
  const registration = reader.object(source['registration'], REGISTRATION_PATH);
  const [brief, design, slices] = DOC_NAMES.map((doc) => documentOf(reader, doc, documents[doc]));
  if (brief === undefined || design === undefined || slices === undefined) {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: documents are missing.');
  }
  return finish(reader, {
    id: reader.str(source, 'data', 'id'),
    title: reader.optStr(source, 'data', 'title'),
    stage: reader.str(source, 'data', 'stage'),
    next: reader.str(source, 'data', 'next'),
    documents: { brief, design, slices },
    registration: {
      expected: reader.strList(registration, REGISTRATION_PATH, 'expected'),
      registered: reader.strList(registration, REGISTRATION_PATH, 'registered'),
      complete: reader.bool(registration, REGISTRATION_PATH, 'complete'),
    },
    acceptance: acceptanceOf(reader, source['acceptance']),
  });
}

function listDocument(reader: Reader, doc: DocName, value: unknown, path: string): ChangeListDocument {
  const source = reader.object(value, `${path}.${doc}`);
  return { state: stateOf(reader, source, `${path}.${doc}`), digest: digestOf(reader, source, `${path}.${doc}`) };
}

function listEntry(reader: Reader, value: unknown, index: number): ChangeListEntry {
  const path = `data.changes[${String(index)}]`;
  const source = reader.object(value, path);
  const id = reader.str(source, path, 'id');
  if (!reader.bool(source, path, 'valid')) {
    const error = reader.object(source['error'], `${path}.error`);
    return { id, title: reader.optStr(source, path, 'title'), valid: false, stage: null, next: null, documents: null, accepted: false, error: { code: reader.str(error, `${path}.error`, 'code'), message: reader.str(error, `${path}.error`, 'message') } };
  }
  const documents = reader.object(source['documents'], `${path}.documents`);
  const [brief, design, slices] = DOC_NAMES.map((doc) => listDocument(reader, doc, documents[doc], `${path}.documents`));
  const states = brief === undefined || design === undefined || slices === undefined ? null : { brief, design, slices };
  return { id, title: reader.optStr(source, path, 'title'), valid: true, stage: reader.str(source, path, 'stage'), next: reader.str(source, path, 'next'), documents: states, accepted: reader.bool(source, path, 'accepted'), error: null };
}

/** `change list`. */
export function parseChangeList(data: unknown): Result<ChangeListEntry[]> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const version = checkSchemaVersion(source, 'schemaVersion', 'data');
  if (!version.ok) {
    return version;
  }
  return finish(reader, reader.list(source, 'data', 'changes').map((item, index) => listEntry(reader, item, index)));
}

/** `change new`. */
export function parseChangeCreated(data: unknown): Result<ChangeCreated> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  return finish(reader, { id: reader.str(source, 'data', 'id'), title: reader.str(source, 'data', 'title'), stage: reader.str(source, 'data', 'stage') });
}

/** `change register`: warnings are printed as `{ message }` objects; only their text is kept. */
export function parseChangeRegistered(data: unknown): Result<ChangeRegistered> {
  const reader = createReader();
  const source = reader.object(data, 'data');
  const warnings = Array.isArray(source['warnings']) ? source['warnings'].flatMap((item: unknown) => (isRecord(item) && typeof item['message'] === 'string' ? [item['message']] : [])) : [];
  return finish(reader, { registered: reader.strList(source, 'data', 'registered'), alreadyRegistered: reader.strList(source, 'data', 'alreadyRegistered'), warnings, stage: reader.str(source, 'data', 'stage') });
}

/** The subcommands `change --help` lists; an older CLI lists `validate` and `export` only. */
export const CHANGE_SUBCOMMANDS = ['new', 'list', 'status', 'approve', 'skip', 'register'] as const;

/** The subcommands of the `change` family that `change --help` names, read from its help text. */
export function parseChangeHelp(data: unknown): Result<readonly string[]> {
  const help = isRecord(data) ? data['help'] : undefined;
  if (typeof help !== 'string') {
    return fail('TINYSDD_INVALID_OUTPUT', 'Unexpected tinysdd output: change --help printed no help text.');
  }
  const names = help.split('\n').flatMap((line) => {
    const match = /^ {2}([a-z]+)\s{2,}\S/u.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
  return ok(names);
}
