import { readdir } from 'node:fs/promises';
import { describeError, fail, ok, type Result } from '../result.js';
import { reportPath } from '../review/report.js';

/** What a suggestion list may hold, and how much of a project one request may look at. */
export const MAX_SUGGESTIONS = 20;
export const MAX_WALK_ENTRIES = 20_000;
export const MAX_REVIEW_ENTRIES = 5_000;
export const MAX_WALK_DEPTH = 12;
export const MAX_QUERY_LENGTH = 200;

const REVIEWS = 'docs/reviews';
const SKIPPED = new Set(['.git', 'node_modules', '.tinysdd/runs']);
const ROUND = /^round-(\d+)\.md$/u;

export interface FileSuggestions {
  /** Project-relative paths with `/` separators: the task's reports (newest round first), other files of `docs/reviews`, then the rest. */
  readonly files: readonly string[];
  /** True when the walk hit its entry or depth bound, or more files match than are listed. */
  readonly truncated: boolean;
  /** The newest review-loop report of the task, whatever the query; null when there is none. */
  readonly latestReport: string | null;
}

interface Folder {
  readonly rel: string;
  readonly depth: number;
}

interface WalkOptions {
  readonly want?: number;
  readonly accept?: (path: string) => boolean;
  readonly skip: ReadonlySet<string>;
}

interface Found {
  readonly paths: string[];
  readonly truncated: boolean;
}

function byName(a: string, b: string): number {
  return Number(a > b) - Number(a < b);
}

/** One bounded walk: the entry budget is spent as entries are looked at, whatever they turn out to be. */
class Walker {
  readonly paths: string[] = [];
  truncated = false;
  private left: number;
  private done = false;

  constructor(
    private readonly root: string,
    private readonly options: WalkOptions,
    budget: number,
  ) {
    this.left = budget;
  }

  async run(start: string): Promise<Found> {
    const pending: Folder[] = [{ rel: start, depth: start === '' ? 0 : start.split('/').length }];
    for (let next = pending.pop(); next !== undefined && !this.done; next = pending.pop()) {
      const folders = await this.visit(next);
      pending.push(...folders.reverse());
    }
    return { paths: this.paths, truncated: this.truncated };
  }

  private async visit(folder: Folder): Promise<Folder[]> {
    let names;
    try {
      names = await readdir(folder.rel === '' ? this.root : `${this.root}/${folder.rel}`, { withFileTypes: true });
    } catch {
      return [];
    }
    names.sort((a, b) => byName(a.name, b.name));
    const folders: Folder[] = [];
    for (const entry of names) {
      if (!this.spend()) {
        break;
      }
      const rel = folder.rel === '' ? entry.name : `${folder.rel}/${entry.name}`;
      if (this.options.skip.has(rel) || this.options.skip.has(entry.name)) {
        continue;
      }
      if (entry.isDirectory()) {
        this.enter(folders, rel, folder.depth + 1);
      } else if (entry.isFile()) {
        this.collect(rel);
      }
    }
    return folders;
  }

  private spend(): boolean {
    if (this.done) {
      return false;
    }
    if (this.left <= 0) {
      this.truncated = true;
      this.done = true;
      return false;
    }
    this.left -= 1;
    return true;
  }

  private enter(folders: Folder[], rel: string, depth: number): void {
    if (depth > MAX_WALK_DEPTH) {
      this.truncated = true;
    } else {
      folders.push({ rel, depth });
    }
  }

  private collect(rel: string): void {
    if (this.options.accept?.(rel) ?? true) {
      this.paths.push(rel);
      this.done = this.options.want !== undefined && this.paths.length >= this.options.want;
    }
  }
}

function roundOf(path: string, folder: string): number | null {
  if (!path.startsWith(`${folder}/`)) {
    return null;
  }
  const match = ROUND.exec(path.slice(folder.length + 1));
  return match?.[1] === undefined ? null : Number(match[1]);
}

function byRoundThenName(folder: string): (a: string, b: string) => number {
  return (a, b) => {
    const left = roundOf(a, folder);
    const right = roundOf(b, folder);
    if (left !== null && right !== null) {
      return right - left;
    }
    if (left === null && right === null) {
      return byName(a, b);
    }
    return left === null ? 1 : -1;
  };
}

/** The query is matched as plain text, so only a path-like way out of the project is refused. */
export function checkQuery(query: string): Result<string> {
  if (query.length > MAX_QUERY_LENGTH || query.includes('\0') || query.split(/[\\/]/u).includes('..')) {
    return fail('INVALID_QUERY', `q must be plain text of at most ${String(MAX_QUERY_LENGTH)} characters and name no ".." segment.`);
  }
  return ok(query.toLowerCase());
}

/**
 * Suggests files of the project for the review notes field. `projectRoot` should be the project's real path; the walk lists only
 * regular files it reaches without a symlink, skips `.git`, `node_modules` and `.tinysdd/runs`, and is bounded in entries and depth.
 */
export async function suggestFiles(projectRoot: string, query: string, taskId: string | null): Promise<Result<FileSuggestions>> {
  const wanted = checkQuery(query);
  if (!wanted.ok) {
    return wanted;
  }
  const folder = taskId !== null && reportPath(taskId, 1).ok ? `${REVIEWS}/${taskId}` : null;
  try {
    const reviews = await new Walker(projectRoot, { skip: SKIPPED }, MAX_REVIEW_ENTRIES).run(REVIEWS);
    const ordered = [...reviews.paths].sort(byRoundThenName(folder ?? '\0'));
    const latestReport = folder === null ? null : (ordered.find((path) => roundOf(path, folder) !== null) ?? null);
    const matches = (path: string): boolean => path.toLowerCase().includes(wanted.value);
    const first = ordered.filter(matches);
    const rest = await new Walker(projectRoot, { want: MAX_SUGGESTIONS + 1, accept: matches, skip: new Set([...SKIPPED, REVIEWS]) }, MAX_WALK_ENTRIES).run('');
    const all = [...first, ...rest.paths];
    return ok({ files: all.slice(0, MAX_SUGGESTIONS), truncated: reviews.truncated || rest.truncated || all.length > MAX_SUGGESTIONS, latestReport });
  } catch (error) {
    return fail('FILE_NOT_FOUND', `The project files cannot be listed: ${describeError(error)}`);
  }
}
