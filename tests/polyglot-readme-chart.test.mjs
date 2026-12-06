import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chartSvg, readmeRows } from '../bench/polyglot/readme-chart.mjs';

test('reads the README benchmark table rows', () => {
  const rows = readmeRows('## Benchmark results\n\n| Model (host) | pass@1 | pass@2 | min/task |\n| --- | ---: | ---: | ---: |\n| a (Titan) | 71.5% | 88.4% | 1.3 |\n\n## Next\n| b | 1% | 2% | 3 |\n');
  assert.deepEqual(rows, [{ label: 'a (Titan)', pass1: 71.5, pass2: 88.4, minutes: '1.3' }]);
});

test('the committed README chart matches the README table', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const committed = await readFile(new URL('../docs/assets/polyglot-scores.svg', import.meta.url), 'utf8');
  assert.equal(committed, chartSvg(readmeRows(readme)), 'run node bench/polyglot/readme-chart.mjs after editing the README benchmark table');
});
