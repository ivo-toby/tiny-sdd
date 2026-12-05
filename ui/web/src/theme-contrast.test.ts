import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const STYLESHEET = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
const MIN_CONTRAST = 4.5;
const HEX = /#[0-9a-f]{6}\b/giu;

function block(selector: string): string {
  const start = STYLESHEET.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} is in the stylesheet`);
  return STYLESHEET.slice(start, STYLESHEET.indexOf('\n}', start));
}

/** Every `--name: value` of a block; a gradient yields all its hex stops, which are all checked. */
function tokens(selector: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const line of block(selector).split('\n')) {
    const match = /^\s*--([a-z0-9-]+):\s*(.+);$/u.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      found.set(match[1], match[2].match(HEX) ?? []);
    }
  }
  return found;
}

function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: string, second: string): number {
  const [high = 0, low = 0] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

const TEXT = ['ink', 'ink-2', 'muted', 'accent', 'turn', 'ok', 'bad'];
const GROUNDS = ['bg', 'surface', 'panel', 'ground', 'topbar-bg', 'status-bg', 'turn-card', 'selected', 'run-bg', 'turn-bg', 'ok-bg', 'bad-bg'];
/** Pairs that never meet: an accent colour is not used as text on a tint made for another colour. */
const SKIPPED = new Set(['ok on turn-bg', 'ok on bad-bg', 'bad on ok-bg', 'bad on turn-bg', 'turn on ok-bg', 'turn on bad-bg', 'ok on run-bg', 'bad on run-bg', 'turn on run-bg', 'ok on turn-card', 'bad on turn-card']);

/** The pairs of a text token on a ground token (every stop of a gradient) that fall below the minimum. */
function lowContrast(values: Map<string, string[]>, text: string, ground: string): string[] {
  const [ink] = values.get(text) ?? [];
  const stops = values.get(ground) ?? [];
  assert.ok(ink !== undefined && stops.length > 0, `${text} and ${ground} are tokens`);
  const checked = SKIPPED.has(`${text} on ${ground}`) ? [] : stops;
  return checked.filter((stop) => contrast(ink, stop) < MIN_CONTRAST).map((stop) => `${text} ${ink} on ${ground} ${stop}: ${contrast(ink, stop).toFixed(2)}`);
}

describe('the stylesheet', () => {
  it('is dark by default and never follows the system colour scheme', () => {
    assert.match(block(':root'), /color-scheme: dark;/u);
    assert.match(block(':root[data-theme="light"]'), /color-scheme: light;/u);
    assert.doesNotMatch(STYLESHEET, /prefers-color-scheme/u);
  });

  for (const [name, selector] of [['dark', ':root'], ['light', ':root[data-theme="light"]']] as const) {
    it(`keeps text at 4.5:1 or better on its grounds in the ${name} theme`, () => {
      const values = tokens(selector);
      const low = TEXT.flatMap((text) => GROUNDS.flatMap((ground) => lowContrast(values, text, ground)));
      assert.deepEqual(low, []);
    });
  }
});
