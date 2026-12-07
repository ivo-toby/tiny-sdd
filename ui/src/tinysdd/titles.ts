import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TaskSummary } from '../api/contract.js';
import { readTaskFile } from '../api/task-files.js';
import { briefSummary } from './brief-summary.js';

export const MAX_TITLE_CHARS = 120;
const FENCE = /^\s*(```|~~~)/;
const CLOSING_MARKS = /\s+#+\s*$/;
const ELLIPSIS = '…';

function clip(text: string): string {
  return text.length > MAX_TITLE_CHARS ? `${text.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}${ELLIPSIS}` : text;
}

/**
 * The first Markdown heading of a brief (a line starting with `#`, marks stripped; lines
 * inside code fences do not count), else its first non-empty line, at most 120 characters.
 */
export function briefTitle(text: string): string | null {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  let fenced = false;
  let heading: string | null = null;
  for (const line of lines) {
    if (FENCE.test(line)) {
      fenced = !fenced;
    } else if (!fenced && line.startsWith('#')) {
      const stripped = line.replace(/^#+/, '').replace(CLOSING_MARKS, '').trim();
      if (stripped !== '') {
        heading = stripped;
        break;
      }
    }
  }
  const chosen = heading ?? lines.find((line) => line !== '') ?? null;
  return chosen === null ? null : clip(chosen);
}

interface Cached {
  readonly signature: string;
  readonly title: string | null;
  readonly summary: TaskSummary | null;
}

export interface Titled {
  readonly brief: string;
  readonly title: string | null;
  readonly summary: TaskSummary | null;
}

export interface TitleReader {
  /** The tasks with their `title` and `summary`; a brief is read again only when its mtime or size changed. */
  withTitles<T extends Titled>(tasks: readonly T[]): Promise<T[]>;
}

async function signatureOf(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? `${String(info.mtimeMs)}:${String(info.size)}` : null;
  } catch {
    return null;
  }
}

export function createTitleReader(projectPath: string): TitleReader {
  const cache = new Map<string, Cached>();
  const briefOf = async (brief: string): Promise<Pick<Cached, 'title' | 'summary'>> => {
    const signature = await signatureOf(resolve(projectPath, brief));
    if (signature === null) {
      cache.delete(brief);
      return { title: null, summary: null };
    }
    const known = cache.get(brief);
    if (known?.signature === signature) {
      return known;
    }
    const read = await readTaskFile(projectPath, brief);
    const found = { signature, title: read.ok ? briefTitle(read.value.text) : null, summary: read.ok ? briefSummary(read.value.text) : null };
    cache.set(brief, found);
    return found;
  };
  return {
    async withTitles(tasks) {
      const titled = await Promise.all(
        tasks.map(async (task) => {
          const { title, summary } = await briefOf(task.brief);
          return { ...task, title, summary };
        }),
      );
      const briefs = new Set(tasks.map((task) => task.brief));
      for (const key of [...cache.keys()]) {
        if (!briefs.has(key)) {
          cache.delete(key);
        }
      }
      return titled;
    },
  };
}
