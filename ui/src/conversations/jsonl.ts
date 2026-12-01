import { StringDecoder } from 'node:string_decoder';

const LF = '\n';
const CR = '\r';

/**
 * Splits a byte stream into records on LF only. Pi's protocol allows U+2028 and
 * U+2029 inside a JSON string, so `readline` (which also splits there) is wrong.
 * A record longer than `maxLineChars` is dropped and reported once as `overflow`.
 */
export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private skipping = false;

  constructor(private readonly maxLineChars: number) {}

  /** The complete records in `chunk`, without their line ends. `overflow` counts records dropped for size. */
  push(chunk: Buffer | string): { readonly lines: string[]; readonly overflow: number } {
    const text = this.pending + (typeof chunk === 'string' ? chunk : this.decoder.write(chunk));
    const parts = text.split(LF);
    this.pending = parts.pop() ?? '';
    const lines: string[] = [];
    let overflow = 0;
    for (const part of parts) {
      if (this.skipping) {
        this.skipping = false;
        overflow += 1;
        continue;
      }
      const line = part.endsWith(CR) ? part.slice(0, -1) : part;
      if (line.length > this.maxLineChars) {
        overflow += 1;
      } else if (line !== '') {
        lines.push(line);
      }
    }
    if (this.pending.length > this.maxLineChars) {
      this.pending = '';
      this.skipping = true;
    }
    return { lines, overflow };
  }

  /** The unterminated rest at the end of the stream, if any. */
  end(): string | undefined {
    const rest = (this.pending + this.decoder.end()).replace(/\r$/u, '');
    this.pending = '';
    return rest === '' || this.skipping ? undefined : rest;
  }
}
