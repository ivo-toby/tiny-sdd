import { fail, ok, type Result } from '../result.js';

const WHITESPACE = /\s/u;

/** Splits a command line into words. Single or double quotes group words; there is no other escape and no shell. */
export function splitCommandLine(line: string): Result<string[]> {
  const words: string[] = [];
  let current = '';
  let started = false;
  let quote: string | undefined;
  for (const char of line) {
    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined;
      } else {
        current += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (WHITESPACE.test(char)) {
      if (started) {
        words.push(current);
      }
      current = '';
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote !== undefined) {
    return fail('MCP_INVALID', 'The command has a quote that is never closed.');
  }
  if (started) {
    words.push(current);
  }
  return ok(words);
}
