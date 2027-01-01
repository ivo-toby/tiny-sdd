import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { commandHelp, GLOBAL_FLAGS } from '../src/cli-help.mjs';
import { PACKAGED_RESOURCES } from '../scripts/verify-package.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const route = 'skills/tinysdd/references/whole-workflow.md';
const newFiles = [
  route,
  'skills/tinysdd/assets/review/document-review.md',
  'skills/tinysdd/assets/review/candidate-review.md',
];
// The skill and doc files that point at the route.
const changedFiles = [
  'skills/tinysdd/SKILL.md',
  'skills/tinysdd/references/cli-workflow.md',
  route,
  'skills/tinysdd/assets/review/document-review.md',
  'skills/tinysdd/assets/review/candidate-review.md',
  'skills/tinysdd/assets/harness/claude/tinysdd-frontier/SKILL.md',
  'skills/tinysdd/assets/harness/claude/tinysdd-frontier/specify/SKILL.md',
  'skills/tinysdd/assets/harness/claude/tinysdd-frontier/plan/SKILL.md',
  'skills/tinysdd/assets/harness/claude/tinysdd-frontier/slice/SKILL.md',
  'skills/tinysdd/assets/harness/claude/tinysdd-frontier/references/phase-workflow.md',
  'docs/quickstart.md',
];

async function read(path) {
  return readFile(join(root, path), 'utf8');
}

// Blanks fenced code blocks, keeping line numbers, so prose rules skip them.
function withoutFences(text) {
  return text.replace(/^(```|~~~)[\s\S]*?^\1[ \t]*$/gmu, (block) => block.replace(/[^\n]/gu, ' '));
}

// GitHub's heading anchor rule, for the anchors this change adds.
function slugify(heading) {
  return heading.replace(/`/gu, '').trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /gu, '-');
}

// Command lines of a document: fenced lines (with `\` continuations joined) and inline code.
function commandLines(text) {
  const lines = [];
  for (const block of text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gmu)) {
    const joined = block[1].replace(/\\\n\s*/gu, ' ');
    for (const line of joined.split('\n')) if (line.includes('tinysdd ')) lines.push(line);
  }
  for (const span of text.matchAll(/`([^`\n]*tinysdd [^`\n]*)`/gu)) lines.push(span[1]);
  return lines;
}

// The command words and the flags of one `tinysdd` invocation. Words are the plain lowercase tokens before the first
// other token; flags are collected from the whole line, so a value such as ID does not hide the flags after it.
function parseInvocation(line) {
  const tokens = line.slice(line.indexOf('tinysdd ') + 'tinysdd '.length).split(/\s+/u).filter(Boolean);
  const words = [];
  const flags = [];
  let inWords = true;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i].replace(/[,;.:]$/u, '');
    if (token.startsWith('--')) {
      if (words.length > 0) inWords = false;
      flags.push(token.replace(/=.*$/u, ''));
      if (token === '--project') i += 1;
      continue;
    }
    if (inWords && /^[a-z][a-z-]*$/u.test(token)) words.push(token);
    else inWords = false;
  }
  return { command: words[0], subcommand: words[1], flags };
}

// Every flag name the CLI help data declares, and the global flags.
const helpSource = await read('src/cli-help.mjs');
const knownFlags = new Set([...helpSource.matchAll(/--[a-z][a-z0-9-]*/gu)].map((m) => m[0]));
for (const entry of GLOBAL_FLAGS) {
  for (const name of entry.flag.match(/--[a-z][a-z0-9-]*/gu) ?? []) knownFlags.add(name);
}

test('the route and its two review prompts exist and ship in the package', async () => {
  for (const path of newFiles) {
    await access(join(root, path));
    assert.ok(PACKAGED_RESOURCES.includes(path), `${path} is not in PACKAGED_RESOURCES`);
  }
  const pkg = JSON.parse(await read('package.json'));
  assert.ok(pkg.files.includes('skills/'), 'package.json ships skills/');
});

test('relative links in the changed skill and doc files resolve, with their anchors', async () => {
  const problems = [];
  for (const file of changedFiles) {
    const text = withoutFences(await read(file));
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/gu)) {
      const target = match[1];
      if (/^(https?:|mailto:)/u.test(target)) continue;
      const [pathPart, anchor] = target.split('#');
      const resolved = pathPart === '' ? join(root, file) : resolve(dirname(join(root, file)), pathPart);
      const display = `${file} -> ${target}`;
      try {
        await access(resolved);
      } catch {
        problems.push(`missing file: ${display}`);
        continue;
      }
      if (anchor === undefined || !resolved.endsWith('.md')) continue;
      const body = withoutFences(await readFile(resolved, 'utf8'));
      const anchors = new Set([...body.matchAll(/^#{1,6} (.+)$/gmu)].map((h) => slugify(h[1])));
      if (!anchors.has(anchor)) problems.push(`missing anchor: ${display} (${relative(root, resolved)})`);
    }
  }
  assert.deepEqual(problems, []);
});

test('every `tinysdd <command> <sub>` in the route exists in the CLI help data', async () => {
  const problems = [];
  let checked = 0;
  for (const line of commandLines(await read(route))) {
    const { command, subcommand } = parseInvocation(line);
    if (command === undefined || command === 'help') continue;
    const top = commandHelp(command);
    if (top === undefined) {
      problems.push(`unknown command "${command}": ${line.trim()}`);
      continue;
    }
    checked += 1;
    // Commands with subcommands list them in their top-level help. A second word there must be one of them.
    const listsSubcommands = top.includes('<subcommand>');
    if (listsSubcommands && subcommand !== undefined && commandHelp(command, subcommand) === undefined) {
      problems.push(`unknown subcommand "${command} ${subcommand}": ${line.trim()}`);
    }
  }
  assert.ok(checked > 0, 'the route names at least one command');
  assert.deepEqual(problems, []);
});

test('every `--flag` on a command line of the route is a flag of that command', async () => {
  const problems = [];
  for (const line of commandLines(await read(route))) {
    const { command, subcommand, flags } = parseInvocation(line);
    if (command === undefined || commandHelp(command) === undefined) continue;
    const helpText = commandHelp(command, subcommand ?? '') ?? commandHelp(command);
    for (const flag of flags) {
      if (GLOBAL_FLAGS.some((entry) => entry.flag.includes(flag))) continue;
      if (!new RegExp(`${flag}(?![a-z0-9-])`, 'u').test(helpText)) {
        problems.push(`${flag} is not a flag of "${command} ${subcommand ?? ''}": ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('every `--flag` anywhere in the route exists in the CLI help data', async () => {
  const text = await read(route);
  const unknown = [...new Set([...text.matchAll(/--[a-z][a-z0-9-]*/gu)].map((m) => m[0]))]
    .filter((flag) => !knownFlags.has(flag));
  assert.deepEqual(unknown, []);
});
