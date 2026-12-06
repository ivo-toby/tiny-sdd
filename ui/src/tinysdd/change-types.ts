// What `tinysdd change list|status|approve|skip|register` print (#256), as the daemon reads it.

export const DOC_NAMES = ['brief', 'design', 'slices'] as const;
export type DocName = (typeof DOC_NAMES)[number];

export function isDocName(value: string): value is DocName {
  return DOC_NAMES.some((name) => name === value);
}

export const DOC_STATES = ['missing', 'draft', 'approved', 'stale', 'skipped'] as const;
export type DocState = (typeof DOC_STATES)[number];

export interface ChangeFile {
  /** Project-relative. */
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface ChangeApproval {
  readonly by: string;
  readonly at: string;
  readonly digest: string;
}

export interface ChangeSkip {
  readonly by: string;
  readonly at: string;
  readonly reason: string;
}

/** What `change approve` would answer now: `{ ok: true }`, or the code and message it would refuse with. */
export type Approvable = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string };

export interface ChangeDocument {
  readonly doc: DocName;
  readonly state: DocState;
  readonly digest: string | null;
  readonly files: readonly ChangeFile[];
  readonly approval: ChangeApproval | null;
  readonly skip: ChangeSkip | null;
  readonly approvable: Approvable | null;
}

export interface ChangeRegistration {
  readonly expected: readonly string[];
  readonly registered: readonly string[];
  readonly complete: boolean;
}

export interface ChangeStatus {
  readonly id: string;
  readonly title: string | null;
  /** `idea`, `brief`, `design`, `slices`, `build` or `accepted`; kept as text so a new stage shows up. */
  readonly stage: string;
  readonly next: string;
  readonly documents: Readonly<Record<DocName, ChangeDocument>>;
  readonly registration: ChangeRegistration;
  readonly acceptance: { readonly by: string; readonly at: string } | null;
}

export interface ChangeListDocument {
  readonly state: DocState;
  readonly digest: string | null;
}

export interface ChangeListEntry {
  readonly id: string;
  readonly title: string | null;
  /** False for a change `list` could not read; then `error` says why and the rest is null. */
  readonly valid: boolean;
  readonly stage: string | null;
  readonly next: string | null;
  readonly documents: Readonly<Record<DocName, ChangeListDocument>> | null;
  readonly accepted: boolean;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export interface ChangeRegistered {
  readonly registered: readonly string[];
  readonly alreadyRegistered: readonly string[];
  readonly warnings: readonly string[];
  readonly stage: string;
}

export interface ChangeCreated {
  readonly id: string;
  readonly title: string;
  readonly stage: string;
}
