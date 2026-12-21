#!/usr/bin/env node
// Sorts the README benchmark table on pass@1 and draws three charts from it in
// docs/assets: scores, minutes per task, and pass@1 against minutes per task.
// Rerun after editing the table:
//   node bench/polyglot/readme-chart.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const cellsOf = (line) => line.split('|').slice(1, -1).map((cell) => cell.trim());

export function readmeRows(readme) {
  const start = readme.indexOf('## Benchmark results');
  if (start === -1) throw new Error('README has no "## Benchmark results" section');
  const lines = readme.slice(start).split(/\n## /)[0].split('\n');
  const headerIndex = lines.findIndex((line) => /^\| Model \|.*pass@1/.test(line));
  if (headerIndex === -1) throw new Error('README benchmark table has no header');
  const header = cellsOf(lines[headerIndex]);
  const col = (name) => header.findIndex((cell) => cell.toLowerCase().startsWith(name));
  const at = { model: col('model'), quant: col('quant'), settings: col('bench key'), pass1: col('pass@1'), pass2: col('pass@2'), minutes: col('min/task') };
  const rows = [];
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.startsWith('|')) break;
    const cells = cellsOf(line);
    const settings = at.settings === -1 ? '' : cells[at.settings];
    rows.push({
      line,
      model: cells[at.model],
      quant: at.quant === -1 ? '' : cells[at.quant],
      // Settings after the bench key, e.g. "`qwen4xh`: reasoning effort xhigh, Pi 1.5.2" -> "reasoning effort xhigh".
      setting: (settings.split(':')[1] ?? '').split(',')[0].trim(),
      pass1: Number.parseFloat(cells[at.pass1]),
      pass2: Number.parseFloat(cells[at.pass2]),
      minutes: Number.parseFloat(cells[at.minutes]),
    });
  }
  if (rows.length === 0) throw new Error('README benchmark table has no rows');
  rows.sort((a, b) => b.pass1 - a.pass1 || b.pass2 - a.pass2);
  // A model that appears twice is told apart by its setting.
  for (const row of rows) {
    const twin = rows.filter((other) => other.model === row.model).length > 1;
    const quant = row.quant && row.quant !== 'unknown' ? ` ${row.quant}` : '';
    row.short = twin && row.setting ? `${row.model} (${row.setting})` : row.model;
    row.label = `${row.model}${quant}${twin && row.setting ? `, ${row.setting}` : ''}`;
  }
  return rows;
}

// Rewrites the table rows in pass@1 order; the rows are contiguous, so replace the block.
export function sortedReadme(readme, rows) {
  const lines = readme.split('\n');
  const first = lines.findIndex((line) => rows.some((row) => row.line === line));
  lines.splice(first, rows.length, ...rows.map((row) => row.line));
  return lines.join('\n');
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const STYLE = `<style>
  .surface { fill: #ffffff; } .ink { fill: #191919; } .muted { fill: #666666; } .grid { stroke: #e5e5e5; }
  .p1 { fill: #257de0; } .p2 { fill: #f47230; } .gap { stroke: #ffffff; } .dot { fill: #257de0; stroke: #ffffff; }
  @media (prefers-color-scheme: dark) {
    .surface { fill: #191919; } .ink { fill: #efefef; } .muted { fill: #9c9c9c; } .grid { stroke: #333333; }
    .p1 { fill: #338ced; } .p2 { fill: #e76624; } .gap { stroke: #191919; } .dot { fill: #338ced; stroke: #191919; }
  }
</style>`;

function open(width, height, title, desc) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="t d" font-family="${FONT}">`,
    `<title id="t">${escape(title)}</title>`,
    `<desc id="d">${escape(desc)}</desc>`,
    STYLE,
    `<rect class="surface" width="${width}" height="${height}" rx="6"/>`,
  ];
}

// Horizontal bars with a square baseline end and a rounded data end.
function bar(out, cls, x0, y, w, h) {
  if (w <= 0) return;
  out.push(`<rect class="${cls}" x="${x0}" y="${y}" width="${w}" height="${h}" rx="4"/>`);
  out.push(`<rect class="${cls}" x="${x0}" y="${y}" width="${Math.min(8, w)}" height="${h}"/>`);
}

const LABEL_WIDTH = 330;

// Bar per model: pass@1, then the points the revision adds up to pass@2.
export function chartSvg(rows) {
  const width = 860;
  const plotWidth = width - LABEL_WIDTH - 96;
  const top = 64, rowHeight = 30, barHeight = 16;
  const height = top + rows.length * rowHeight + 34;
  const x = (pct) => LABEL_WIDTH + (pct / 100) * plotWidth;
  const out = open(width, height, 'Aider polyglot benchmark: pass@1 and pass@2 per model',
    rows.map((r) => `${r.label}: pass@1 ${r.pass1}%, pass@2 ${r.pass2}%`).join('; '));
  out.push(`<text class="ink" x="16" y="26" font-size="15" font-weight="600">Aider polyglot, 207 exercises: share solved</text>`);
  out.push(`<rect class="p1" x="${LABEL_WIDTH}" y="38" width="12" height="12" rx="2"/><text class="ink" x="${LABEL_WIDTH + 18}" y="48" font-size="12">pass@1 (first attempt)</text>`);
  out.push(`<rect class="p2" x="${LABEL_WIDTH + 170}" y="38" width="12" height="12" rx="2"/><text class="ink" x="${LABEL_WIDTH + 188}" y="48" font-size="12">added by the revision (pass@2)</text>`);
  for (const tick of [0, 25, 50, 75, 100]) {
    out.push(`<line class="grid" x1="${x(tick)}" y1="${top - 4}" x2="${x(tick)}" y2="${top + rows.length * rowHeight}" stroke-width="1"/>`);
    out.push(`<text class="muted" x="${x(tick)}" y="${top + rows.length * rowHeight + 18}" font-size="11" text-anchor="middle">${tick}%</text>`);
  }
  rows.forEach((row, index) => {
    const y = top + index * rowHeight + (rowHeight - barHeight) / 2;
    const mid = y + barHeight / 2 + 4;
    out.push(`<text class="ink" x="${LABEL_WIDTH - 10}" y="${mid}" font-size="12" text-anchor="end">${escape(row.label)}</text>`);
    bar(out, 'p2', x(0), y, x(row.pass2) - x(0), barHeight);
    out.push(`<rect class="p1" x="${x(0)}" y="${y}" width="${x(row.pass1) - x(0)}" height="${barHeight}"/>`);
    out.push(`<line class="gap" x1="${x(row.pass1) + 1}" y1="${y}" x2="${x(row.pass1) + 1}" y2="${y + barHeight}" stroke-width="2"/>`);
    out.push(`<text class="ink" x="${x(row.pass2) + 8}" y="${mid}" font-size="12">${row.pass1.toFixed(1)} → ${row.pass2.toFixed(1)}</text>`);
  });
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

// Bar per model: minutes per task, in the same order as the score chart.
export function timeSvg(rows) {
  const width = 860;
  const plotWidth = width - LABEL_WIDTH - 60;
  const top = 46, rowHeight = 30, barHeight = 16;
  const height = top + rows.length * rowHeight + 34;
  const max = Math.ceil(Math.max(...rows.map((r) => r.minutes)) / 2) * 2;
  const x = (min) => LABEL_WIDTH + (min / max) * plotWidth;
  const out = open(width, height, 'Aider polyglot benchmark: minutes per task per model',
    rows.map((r) => `${r.label}: ${r.minutes} min per task`).join('; '));
  out.push(`<text class="ink" x="16" y="26" font-size="15" font-weight="600">Minutes per task (one attempt plus revision, wall clock)</text>`);
  for (let tick = 0; tick <= max; tick += 2) {
    out.push(`<line class="grid" x1="${x(tick)}" y1="${top - 4}" x2="${x(tick)}" y2="${top + rows.length * rowHeight}" stroke-width="1"/>`);
    out.push(`<text class="muted" x="${x(tick)}" y="${top + rows.length * rowHeight + 18}" font-size="11" text-anchor="middle">${tick} min</text>`);
  }
  rows.forEach((row, index) => {
    const y = top + index * rowHeight + (rowHeight - barHeight) / 2;
    const mid = y + barHeight / 2 + 4;
    out.push(`<text class="ink" x="${LABEL_WIDTH - 10}" y="${mid}" font-size="12" text-anchor="end">${escape(row.label)}</text>`);
    bar(out, 'p1', x(0), y, x(row.minutes) - x(0), barHeight);
    out.push(`<text class="ink" x="${x(row.minutes) + 8}" y="${mid}" font-size="12">${row.minutes.toFixed(1)}</text>`);
  });
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

// Scatter: minutes per task (x) against pass@1 (y). Labels avoid each other greedily.
export function tradeoffSvg(rows) {
  const width = 860, height = 480;
  const left = 64, right = 24, top = 52, bottom = 56;
  const maxX = Math.ceil(Math.max(...rows.map((r) => r.minutes)) / 2) * 2;
  const minY = Math.floor((Math.min(...rows.map((r) => r.pass1)) - 5) / 10) * 10;
  const maxY = Math.min(100, Math.ceil((Math.max(...rows.map((r) => r.pass1)) + 3) / 10) * 10);
  const x = (min) => left + (min / maxX) * (width - left - right);
  const y = (pct) => top + ((maxY - pct) / (maxY - minY)) * (height - top - bottom);
  const out = open(width, height, 'Aider polyglot benchmark: pass@1 against minutes per task',
    rows.map((r) => `${r.label}: ${r.minutes} min per task, pass@1 ${r.pass1}%`).join('; '));
  out.push(`<text class="ink" x="16" y="26" font-size="15" font-weight="600">Speed against quality: top left is fast and good</text>`);
  for (let tick = minY; tick <= maxY; tick += 10) {
    out.push(`<line class="grid" x1="${left}" y1="${y(tick)}" x2="${width - right}" y2="${y(tick)}" stroke-width="1"/>`);
    out.push(`<text class="muted" x="${left - 8}" y="${y(tick) + 4}" font-size="11" text-anchor="end">${tick}%</text>`);
  }
  for (let tick = 0; tick <= maxX; tick += 2) {
    out.push(`<line class="grid" x1="${x(tick)}" y1="${top}" x2="${x(tick)}" y2="${height - bottom}" stroke-width="1"/>`);
    out.push(`<text class="muted" x="${x(tick)}" y="${height - bottom + 18}" font-size="11" text-anchor="middle">${tick}</text>`);
  }
  out.push(`<text class="muted" x="${(left + width - right) / 2}" y="${height - 14}" font-size="12" text-anchor="middle">minutes per task</text>`);
  out.push(`<text class="muted" x="22" y="${(top + height - bottom) / 2}" font-size="12" text-anchor="middle" transform="rotate(-90 22 ${(top + height - bottom) / 2})">pass@1</text>`);
  const boxes = rows.map((r) => ({ x0: x(r.minutes) - 6, x1: x(r.minutes) + 6, y0: y(r.pass1) - 6, y1: y(r.pass1) + 6 }));
  const area = (b, o) => Math.max(0, Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0)) * Math.max(0, Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0));
  const clash = (b) => boxes.reduce((sum, o) => sum + area(b, o), 0);
  for (const row of rows) {
    const px = x(row.minutes), py = y(row.pass1);
    const text = `${row.short} ${row.pass1.toFixed(1)}`;
    const w = text.length * 6.4;
    const spots = [
      { tx: px + 10, ty: py + 4, anchor: 'start', box: { x0: px + 9, x1: px + 11 + w, y0: py - 7, y1: py + 7 } },
      { tx: px - 10, ty: py + 4, anchor: 'end', box: { x0: px - 11 - w, x1: px - 9, y0: py - 7, y1: py + 7 } },
      { tx: px + 8, ty: py - 10, anchor: 'start', box: { x0: px + 7, x1: px + 9 + w, y0: py - 21, y1: py - 7 } },
      { tx: px + 8, ty: py + 20, anchor: 'start', box: { x0: px + 7, x1: px + 9 + w, y0: py + 9, y1: py + 23 } },
      { tx: px - 8, ty: py - 10, anchor: 'end', box: { x0: px - 9 - w, x1: px - 7, y0: py - 21, y1: py - 7 } },
      { tx: px - 8, ty: py + 20, anchor: 'end', box: { x0: px - 9 - w, x1: px - 7, y0: py + 9, y1: py + 23 } },
      { tx: px + 4, ty: py + 30, anchor: 'start', box: { x0: px + 3, x1: px + 5 + w, y0: py + 19, y1: py + 33 } },
      { tx: px + 4, ty: py - 18, anchor: 'start', box: { x0: px + 3, x1: px + 5 + w, y0: py - 29, y1: py - 15 } },
    ].filter((s) => s.box.x0 >= left && s.box.x1 <= width - right && s.box.y0 >= top - 4 && s.box.y1 <= height - bottom + 4);
    // Labels of later (lower-scoring) rows are not placed yet, so their dots are the only obstacles below.
    const spot = spots.find((s) => clash(s.box) === 0) ?? spots.reduce((a, b) => (clash(b.box) < clash(a.box) ? b : a));
    boxes.push(spot.box);
    out.push(`<circle class="dot" cx="${px}" cy="${py}" r="5" stroke-width="2"/>`);
    out.push(`<text class="ink" x="${spot.tx}" y="${spot.ty}" font-size="11" text-anchor="${spot.anchor}">${escape(text)}</text>`);
  }
  out.push('</svg>');
  return `${out.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const readmePath = join(root, 'README.md');
  const readme = readFileSync(readmePath, 'utf8');
  const rows = readmeRows(readme);
  writeFileSync(readmePath, sortedReadme(readme, rows));
  const assets = join(root, 'docs', 'assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'polyglot-scores.svg'), chartSvg(rows));
  writeFileSync(join(assets, 'polyglot-time.svg'), timeSvg(rows));
  writeFileSync(join(assets, 'polyglot-tradeoff.svg'), tradeoffSvg(rows));
  console.error(`wrote 3 charts in ${assets} (${rows.length} models)`);
}
