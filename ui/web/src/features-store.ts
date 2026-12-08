import type { DocName, DocumentView, FeatureDetail, FeaturesData } from '../../src/api/feature-contract.js';
import type { Failure } from './api.js';

/** What the last action said, shown at the top of the Features view and of the document until it is dismissed. */
export interface FeatureNotice {
  readonly tone: 'ok' | 'bad';
  readonly text: string;
  readonly code: string | null;
}

export interface FeaturesList {
  /** The project the list belongs to; null when none is open. */
  projectId: string | null;
  data: FeaturesData | null;
  error: Failure | null;
}

/** The feature whose page is open: its status as the CLI reports it, with who approved what and the interview that made it. */
export interface OpenFeature {
  readonly projectId: string | null;
  readonly feature: string | null;
  data: FeatureDetail | null;
  error: Failure | null;
}

/** The open document: the newest answer of the daemon, and the version the operator is reading. */
export interface OpenDocument {
  /** `projectId/feature/doc`; null when none is open. */
  key: string | null;
  projectId: string | null;
  feature: string | null;
  doc: DocName | null;
  /** The newest answer. Threads, findings and rounds follow it. */
  view: DocumentView | null;
  /** The version on screen. Approval binds this digest, so a newer one is never approved before the operator has read it. */
  shown: DocumentView | null;
  error: Failure | null;
}

export interface FeaturesStore {
  list: FeaturesList;
  detail: OpenFeature;
  open: OpenDocument;
  notice: FeatureNotice | null;
  /** Actions that run now, by label, so a button is disabled while its call is out. */
  busy: Set<string>;
  /** The operator name of the project's review settings; null before it was asked, '' when none is set. */
  operator: string | null;
  /** Text typed into forms, kept across redraws; keyed by form. */
  drafts: Map<string, string>;
  /** Disclosure and toggle state, kept across redraws; keyed by control. */
  flags: Map<string, boolean>;
  /** Counts changes the views redraw for. Typing does not count. */
  version: number;
}

export function emptyOpen(target: { readonly projectId: string; readonly feature: string; readonly doc: DocName } | null): OpenDocument {
  return { key: target === null ? null : documentKey(target.projectId, target.feature, target.doc), projectId: target?.projectId ?? null, feature: target?.feature ?? null, doc: target?.doc ?? null, view: null, shown: null, error: null };
}

export function documentKey(projectId: string, feature: string, doc: DocName): string {
  return `${projectId}/${feature}/${doc}`;
}

export function emptyDetail(target: { readonly projectId: string; readonly feature: string } | null): OpenFeature {
  return { projectId: target?.projectId ?? null, feature: target?.feature ?? null, data: null, error: null };
}

export const features: FeaturesStore = {
  list: { projectId: null, data: null, error: null },
  detail: emptyDetail(null),
  open: emptyOpen(null),
  notice: null,
  busy: new Set(),
  operator: null,
  drafts: new Map(),
  flags: new Map(),
  version: 0,
};

export function draftOf(key: string): string {
  return features.drafts.get(key) ?? '';
}

export function setDraft(key: string, text: string): void {
  if (text === '') {
    features.drafts.delete(key);
  } else {
    features.drafts.set(key, text);
  }
}

export function flagOf(key: string, fallback = false): boolean {
  return features.flags.get(key) ?? fallback;
}

export function setFlag(key: string, value: boolean): void {
  features.flags.set(key, value);
}

/** True when the newest answer is not the version on screen. */
export function isBehind(open: OpenDocument): boolean {
  return open.view !== null && open.shown !== null && open.view.digest !== open.shown.digest;
}

/** What the page can say of a document when it decides which version is on screen. */
interface Readable {
  readonly digest: string | null;
  readonly loop: { readonly state: string } | null;
}

function working(view: Readable | null): boolean {
  return view?.loop?.state === 'writing' || view?.loop?.state === 'reviewing';
}

/**
 * The version on screen after a read. Nothing was on screen to read yet (no file): the first text that appears is the one the
 * reader sees, not a change. While a model writes or reviews the document, and in the read that finds it just ended, the page
 * follows the file too: the operator has not been offered a version yet, and the files land one after the other, so a read in
 * the middle must not become the version every later one is compared with. After that the version on screen stays until the
 * operator reads the newer one.
 */
export function shownAfter<T extends Readable>(previous: T | null, shown: T | null, view: T): T {
  if (working(view) || working(previous) || (shown?.digest ?? null) === null) {
    return view;
  }
  return shown ?? view;
}
