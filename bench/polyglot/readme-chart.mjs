#!/usr/bin/env node
// Sorts the README benchmark table on pass@1 and draws it as
// docs/assets/polyglot-scores.svg, so the chart and the table stay in step.
// Rerun after editing the table:
//   node bench/polyglot/readme-chart.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function readmeRows(readme) {
  const start = readme.indexOf('## Benchmark results');
  if (start === -1) throw new Error('README has no "## Benchmark results" section');
  const section = readme.slice(start).split(/\n## /)[0];
  const rows = [];
  for (const line of section.split('\n')) {
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 4 || !/%$/.test(cells[1])) continue;
    rows.push({ line, label: cells[0], pass1: Number.parseFloat(cells[1]), pass2: Number.parseFloat(cells[2]), minutes: cells[3] });
  }
  if (rows.length === 0) throw new Error('README benchmark table has no rows');
  return rows.sort((a, b) => b.pass1 - a.pass1 || b.pass2 - a.pass2);
}

// Rewrites the table rows in pass@1 order; the rows are contiguous, so replace the block.
export function sortedReadme(readme, rows) {
  const lines = readme.split('\n');
  const first = lines.findIndex((line) => rows.some((row) => row.line === line));
  lines.splice(first, rows.length, ...rows.map((row) => row.line));
  return lines.join('\n');
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Horizontal bar per model: pass@1, then the points the revision adds up to pass@2.
export function chartSvg(rows) {
  const width = 820;
  const labelWidth = 290;
  const valueWidth = 96;
  const plotLeft = labelWidth;
  const plotWidth = width - labelWidth - valueWidth;
  const top = 64;
  const rowHeight = 30;
  const barHeight = 16;
  const height = top + rows.length * rowHeight + 34;
  const x = (pct) => plotLeft + (pct / 100) * plotWidth;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="t d" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif">`);
  out.push('<title id="t">Aider polyglot benchmark: pass@1 and pass@2 per model</title>');
  out.push(`<desc id="d">${escape(rows.map((r) => `${r.label}: pass@1 ${r.pass1}%, pass@2 ${r.pass2}%`).join('; '))}</desc>`);
  out.push(`<style>
  .surface { fill: #ffffff; } .ink { fill: #191919; } .muted { fill: #666666; } .grid { stroke: #e5e5e5; }
  .p1 { fill: #257de0; } .p2 { fill: #f47230; } .gap { stroke: #ffffff; }
  @media (prefers-color-scheme: dark) {
    .surface { fill: #191919; } .ink { fill: #efefef; } .muted { fill: #9c9c9c; } .grid { stroke: #333333; }
    .p1 { fill: #338ced; } .p2 { fill: #e76624; } .gap { stroke: #191919; }
  }
</style>`);
  out.push(`<rect class="surface" width="${width}" height="${height}" rx="6"/>`);
  out.push(`<text class="ink" x="16" y="26" font-size="15" font-weight="600">Aider polyglot, 207 exercises: share solved</text>`);
  const legendX = plotLeft;
  out.push(`<rect class="p1" x="${legendX}" y="38" width="12" height="12" rx="2"/><text class="ink" x="${legendX + 18}" y="48" font-size="12">pass@1 (first attempt)</text>`);
  out.push(`<rect class="p2" x="${legendX + 170}" y="38" width="12" height="12" rx="2"/><text class="ink" x="${legendX + 188}" y="48" font-size="12">added by the revision (pass@2)</text>`);
  for (const tick of [0, 25, 50, 75, 100]) {
    out.push(`<line class="grid" x1="${x(tick)}" y1="${top - 4}" x2="${x(tick)}" y2="${top + rows.length * rowHeight}" stroke-width="1"/>`);
    out.push(`<text class="muted" x="${x(tick)}" y="${top + rows.length * rowHeight + 18}" font-size="11" text-anchor="middle">${tick}%</text>`);
  }
  rows.forEach((row, index) => {
    const y = top + index * rowHeight + (rowHeight - barHeight) / 2;
    const mid = y + barHeight / 2 + 4;
    out.push(`<text class="ink" x="${plotLeft - 10}" y="${mid}" font-size="12" text-anchor="end">${escape(row.label)}</text>`);
    const end1 = x(row.pass1);
    const end2 = x(row.pass2);
    // Rounded outer end, square at the baseline: draw the rounded rect, then cover its left corners.
    out.push(`<rect class="p2" x="${x(0)}" y="${y}" width="${end2 - x(0)}" height="${barHeight}" rx="4"/>`);
    out.push(`<rect class="p2" x="${x(0)}" y="${y}" width="8" height="${barHeight}"/>`);
    out.push(`<rect class="p1" x="${x(0)}" y="${y}" width="${end1 - x(0)}" height="${barHeight}"/>`);
    out.push(`<line class="gap" x1="${end1 + 1}" y1="${y}" x2="${end1 + 1}" y2="${y + barHeight}" stroke-width="2"/>`);
    out.push(`<text class="ink" x="${end2 + 8}" y="${mid}" font-size="12">${row.pass1.toFixed(1)} → ${row.pass2.toFixed(1)}</text>`);
  });
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const readmePath = join(root, 'README.md');
  const readme = readFileSync(readmePath, 'utf8');
  const rows = readmeRows(readme);
  writeFileSync(readmePath, sortedReadme(readme, rows));
  const target = join(root, 'docs', 'assets', 'polyglot-scores.svg');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, chartSvg(rows));
  console.error(`wrote ${target} (${rows.length} models)`);
}
