function runsOf(src: string): Map<number, number[]> {
  const runs = new Map<number, number[]>();
  let at = 0;
  while (at < src.length) {
    if (src[at] !== '`') {
      at += 1;
      continue;
    }
    let end = at;
    while (src[end] === '`') {
      end += 1;
    }
    const list = runs.get(end - at) ?? [];
    list.push(at);
    runs.set(end - at, list);
    at = end;
  }
  return runs;
}

/** The text of a code span: line breaks become spaces, and one space on each side is dropped. */
export function codeText(raw: string): string {
  const flat = raw.replaceAll('\n', ' ');
  return flat.length >= 2 && flat.startsWith(' ') && flat.endsWith(' ') && flat.trim() !== '' ? flat.slice(1, -1) : flat;
}

/**
 * Finds the closing backtick run of a code span. The runs of each length are listed once, and a pointer per
 * length only moves forward, so no run is looked at twice.
 */
export class CodeSpans {
  private readonly runs: Map<number, number[]>;
  private readonly pointers = new Map<number, number>();

  constructor(src: string) {
    this.runs = runsOf(src);
  }

  /** Index of the next run of `size` backticks that starts at or after `from`, or undefined. */
  closeOf(size: number, from: number): number | undefined {
    const list = this.runs.get(size) ?? [];
    let pointer = this.pointers.get(size) ?? 0;
    while (pointer < list.length && (list[pointer] ?? 0) < from) {
      pointer += 1;
    }
    this.pointers.set(size, pointer);
    return list[pointer];
  }
}
