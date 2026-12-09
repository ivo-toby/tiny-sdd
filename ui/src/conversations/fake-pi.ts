import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const EXECUTABLE_MODE = 0o755;

/**
 * A stand-in for `pi --mode rpc`: speaks the JSONL protocol and answers from a script chosen by the
 * words of the prompt (`slow`, `tool`, `dialog`, `error`, `exit`, `stubborn`, `unicode`; anything else
 * is echoed). It keeps the session file like Pi does: nothing is written before the first message,
 * and a later start with the same `--session` path resumes it. It records how it was started in
 * `<session>.invocation.json`. Used by the unit tests and the browser test; no model is involved.
 */
const FAKE_PI_SOURCE = String.raw`#!/usr/bin/env node
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

const argv = process.argv.slice(2);
const flag = (name) => { const at = argv.indexOf(name); return at === -1 ? undefined : argv[at + 1]; };
const sessionFile = flag('--session');
const messages = [];
let streaming = false;
let aborting = false;
let stubborn = false;
const steers = [];
const dialogs = new Map();
let idleWaiters = [];

if (existsSync(sessionFile)) {
  for (const line of readFileSync(sessionFile, 'utf8').split('\n')) {
    if (line === '') continue;
    const entry = JSON.parse(line);
    if (entry.type === 'message') messages.push(entry.message);
  }
}
writeFileSync(sessionFile + '.invocation.json', JSON.stringify({ argv, envKeys: Object.keys(process.env).sort(), cwd: process.cwd(), resumed: messages.length > 0 }));

/** Every model call the fake makes reports usage like Pi does, unless FAKE_PI_NO_USAGE is set; a scripted answer may set its own. */
const usageOf = (override) => {
  if (process.env.FAKE_PI_NO_USAGE) return undefined;
  const u = override ?? {};
  const input = u.input ?? 120;
  const output = u.output ?? 30;
  const cacheRead = u.cacheRead ?? 0;
  const cacheWrite = u.cacheWrite ?? 0;
  const total = u.cost === undefined ? 0.0021 : u.cost;
  return { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } };
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = (record) => process.stdout.write(JSON.stringify(record) + '\n');
const persist = () => {
  const header = { type: 'session', version: 3, id: 'fake', timestamp: new Date().toISOString(), cwd: process.cwd() };
  const lines = [header, ...messages.map((message) => ({ type: 'message', message }))].map((entry) => JSON.stringify(entry));
  writeFileSync(sessionFile, lines.join('\n') + '\n');
};
const respond = (id, command, success, extra) => out({ id, type: 'response', command, success, ...extra });

function userMessage(text) {
  const message = { role: 'user', content: text, timestamp: Date.now() };
  messages.push(message);
  persist();
  out({ type: 'message_start', message });
  out({ type: 'message_end', message });
}

async function say(text, parts, blocks, usage) {
  const message = { role: 'assistant', content: [], stopReason: 'pending', timestamp: Date.now() };
  out({ type: 'message_start', message });
  let index = 0;
  const content = [];
  for (const block of blocks ?? []) {
    if (block.type === 'thinking') {
      out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: index, delta: block.thinking } });
      out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: index, content: block.thinking } });
    }
    content.push(block);
    index += 1;
  }
  for (const part of parts) {
    out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: index, delta: part } });
    await sleep(15);
  }
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: index, content: text } });
  content.push({ type: 'text', text });
  const final = { role: 'assistant', content, stopReason: 'stop', usage: usageOf(usage), timestamp: Date.now() };
  messages.push(final);
  persist();
  out({ type: 'message_end', message: final });
}

async function runTool(id, command, name = 'bash', args = { command }) {
  const call = { type: 'toolCall', id, name, arguments: args };
  const message = { role: 'assistant', content: [{ type: 'thinking', thinking: 'Planning the call.' }, { type: 'text', text: 'Let me look.' }, call], stopReason: 'toolUse', usage: usageOf(), timestamp: Date.now() };
  out({ type: 'message_start', message: { ...message, content: [] } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Planning the call.' } });
  out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'Let me look.' } });
  messages.push(message);
  out({ type: 'message_end', message });
  out({ type: 'tool_execution_start', toolCallId: id, toolName: name, args });
  await sleep(100);
  const result = { content: [{ type: 'text', text: 'ok: 3 tasks registered' }], details: {} };
  out({ type: 'tool_execution_end', toolCallId: id, toolName: name, result, isError: false, durationMs: 100 });
  const resultMessage = { role: 'toolResult', toolCallId: id, toolName: name, content: result.content, isError: false, timestamp: Date.now() };
  messages.push(resultMessage);
  persist();
  out({ type: 'message_end', message: resultMessage });
}

async function slow() {
  let text = '';
  out({ type: 'message_start', message: { role: 'assistant', content: [], stopReason: 'pending' } });
  for (let step = 0; step < 400 && !aborting; step += 1) {
    if (steers.length > 0) {
      const steer = steers.shift();
      userMessage(steer);
      const reply = 'steered: ' + steer;
      out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: reply } });
      text += reply;
      break;
    }
    const part = 'tick' + String(step) + ' ';
    out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: part } });
    text += part;
    await sleep(50);
  }
  const final = { role: 'assistant', content: [{ type: 'text', text }], stopReason: aborting ? 'aborted' : 'stop', timestamp: Date.now() };
  messages.push(final);
  persist();
  out({ type: 'message_end', message: final });
}

const FENCE = String.fromCharCode(96).repeat(3);

const FINDING = { id: 'F1', class: 'P1', file: 'src/a.ts', line: 3, title: 'Off by one in add()', wrong: 'add() returns a - b', expected: 'add() returns a + b', why: 'The brief says add() sums its arguments.' };
const NOTE = { id: 'F2', class: 'P4', file: 'src/a.ts', line: 1, title: 'Name', wrong: 'the parameter names say nothing', expected: 'name them a and b', why: 'Readability only.' };

const NO_LINE = { id: 'F3', class: 'P2', file: 'src/a.ts', line: null, title: 'Missing tests', wrong: 'add() has no test for negative numbers', expected: 'a test for negative numbers', why: 'The brief lists them.' };
const NO_FILE = { id: 'F4', class: 'P3', file: null, line: null, title: 'Brief not followed', wrong: 'the change ignores the second paragraph of the brief', expected: 'handle both paragraphs', why: 'Both are in scope.' };

function reviewAnswer(findings) {
  const block = { tinysddReview: 1, verdict: findings.length === 0 ? 'clean' : 'findings', summary: findings.length === 0 ? 'Nothing found.' : 'add() is wrong.', findings };
  return 'I read src/a.ts and the context.\n\n' + FENCE + 'json\n' + JSON.stringify(block) + '\n' + FENCE + '\n';
}

/** The reviewer: the marker words in the brief pick the script, the round comes from the prompt. */
async function review(text) {
  const round = Number((/Round: (\d+)/.exec(text) ?? [])[1] ?? '1');
  await runTool('read-' + String(round), 'read src/a.ts', 'read', { path: 'src/a.ts' });
  if (text.includes('@@slow')) await sleep(1500);
  if (text.includes('@@hang')) {
    while (!aborting) await sleep(50);
    const stopped = { role: 'assistant', content: [{ type: 'text', text: '' }], stopReason: 'aborted', timestamp: Date.now() };
    messages.push(stopped);
    persist();
    out({ type: 'message_end', message: stopped });
    return;
  }
  let answer;
  if (text.includes('@@malformed')) answer = 'I looked at everything and it is fine.';
  else if (text.includes('@@findings-places')) answer = reviewAnswer([FINDING, NOTE, NO_LINE, NO_FILE]);
  else if (text.includes('@@findings-always')) answer = reviewAnswer([FINDING, NOTE]);
  else if (text.includes('@@findings-then-clean')) answer = round === 1 ? reviewAnswer([FINDING, NOTE]) : reviewAnswer([]);
  else answer = reviewAnswer([]);
  await say(answer, [answer.slice(0, 40), answer.slice(40)]);
}

/**
 * A scripted writer, reviewer or feedback answer for the document loop, chosen by FAKE_PI_SCRIPT (the path of a JSON file
 * { steps: [{ when: [substring, ...], answers: [{ copy: [{ from, to }], write: [{ path, text }], text, hang }] }] }).
 * The first step whose substrings all occur in the message answers; the n-th message that matches a step uses answers[n], the last one
 * repeating. Counts live in <script>.counts.json, so a restarted Pi continues the sequence. Paths are relative to the working
 * folder unless absolute (an absolute path outside it is how a test makes a writer misbehave).
 */
async function scripted(text) {
  const file = process.env.FAKE_PI_SCRIPT;
  const spec = JSON.parse(readFileSync(file, 'utf8'));
  const countsFile = file + '.counts.json';
  const counts = existsSync(countsFile) ? JSON.parse(readFileSync(countsFile, 'utf8')) : {};
  appendFileSync(file + '.messages.jsonl', JSON.stringify(text) + '\n');
  const index = spec.steps.findIndex((step) => step.when.every((part) => text.includes(part)));
  if (index === -1) return false;
  const seen = counts[index] ?? 0;
  counts[index] = seen + 1;
  writeFileSync(countsFile, JSON.stringify(counts));
  const answers = spec.steps[index].answers;
  const answer = answers[Math.min(seen, answers.length - 1)];
  const target = (path) => (isAbsolute(path) ? path : resolve(process.cwd(), path));
  for (const item of answer.copy ?? []) { mkdirSync(dirname(target(item.to)), { recursive: true }); copyFileSync(item.from, target(item.to)); }
  for (const item of answer.write ?? []) { mkdirSync(dirname(target(item.path)), { recursive: true }); writeFileSync(target(item.path), item.text); }
  if (answer.sleep) await sleep(answer.sleep);
  if (answer.hang) {
    if (answer.usage) {
      const partial = { role: 'assistant', content: [{ type: 'text', text: 'Reading the files first.' }], stopReason: 'toolUse', usage: usageOf(answer.usage), timestamp: Date.now() };
      messages.push(partial);
      persist();
      out({ type: 'message_end', message: partial });
    }
    while (!aborting) await sleep(50);
    const stopped = { role: 'assistant', content: [{ type: 'text', text: '' }], stopReason: 'aborted', timestamp: Date.now() };
    messages.push(stopped);
    persist();
    out({ type: 'message_end', message: stopped });
    return true;
  }
  await say(answer.text ?? '', [answer.text ?? ''], undefined, answer.usage);
  return true;
}

async function script(text) {
  if (process.env.FAKE_PI_SCRIPT && await scripted(text)) return;
  if (text.startsWith('Review one run of task')) { await review(text); return; }
  if (text.includes('exit')) process.exit(3);
  if (text.includes('stubborn')) { stubborn = true; process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); await say('Ignoring stop signals.', ['Ignoring stop signals.']); return; }
  if (text.includes('linger')) { await sleep(400); await say('Hello, you said: ' + text, ['Hello, ', 'you said: ', text]); return; }
  if (text.includes('slow')) { await slow(); return; }
  if (text.includes('tool')) {
    await runTool('call-1', 'tinysdd task add --json');
    await say('Done: registered 3 tasks.', ['Done: ', 'registered 3 tasks.']);
    return;
  }
  if (text.includes('dialog')) {
    out({ type: 'extension_ui_request', id: 'ui-1', method: 'confirm', title: 'Proceed?', message: 'x' });
    const answer = await new Promise((resolve) => { dialogs.set('ui-1', resolve); setTimeout(() => resolve({ timeout: true }), 3000); });
    const line = 'dialog cancelled=' + String(answer.cancelled === true);
    await say(line, [line]);
    return;
  }
  if (text.includes('retry')) {
    const failed = { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Overloaded, retrying', usage: usageOf({ input: 50, output: 0 }), timestamp: Date.now() };
    messages.push(failed);
    out({ type: 'message_end', message: failed });
    await say('Second try worked.', ['Second try worked.']);
    return;
  }
  if (text.includes('error')) {
    const final = { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Provider exploded', usage: usageOf({ input: 40, output: 0 }), timestamp: Date.now() };
    messages.push(final);
    persist();
    out({ type: 'message_start', message: { role: 'assistant', content: [], stopReason: 'pending' } });
    out({ type: 'message_end', message: final });
    return;
  }
  if (text.includes('unicode')) { await say('a\u2028b\u2029c', ['a\u2028b', '\u2029c']); return; }
  await say('Hello, you said: ' + text, ['Hello, ', 'you said: ', text]);
}

async function turn(text) {
  streaming = true;
  out({ type: 'agent_start' });
  out({ type: 'turn_start' });
  userMessage(text);
  await script(text);
  out({ type: 'turn_end' });
  out({ type: 'agent_end', messages: [], willRetry: false });
  streaming = false;
  const wasAborting = aborting;
  aborting = false;
  out({ type: 'agent_settled', aborted: wasAborting });
  for (const waiter of idleWaiters) waiter();
  idleWaiters = [];
}

function onCommand(command) {
  const { id, type } = command;
  if (type === 'get_state') return respond(id, type, true, { data: { sessionFile, isStreaming: streaming } });
  if (type === 'get_messages') return respond(id, type, true, { data: { messages } });
  if (type === 'clear_queue') { const dropped = steers.splice(0); return respond(id, type, true, { data: { steering: dropped, followUp: [] } }); }
  if (type === 'abort') {
    if (!streaming) return respond(id, type, true);
    aborting = true;
    idleWaiters.push(() => respond(id, type, true));
    return undefined;
  }
  if (type === 'steer') {
    if (!streaming) return respond(id, type, false, { error: 'Agent is not streaming' });
    steers.push(command.message);
    return respond(id, type, true, { data: { disposition: 'queued' } });
  }
  if (type === 'prompt') {
    if (streaming && command.streamingBehavior === 'steer') {
      steers.push(command.message);
      return respond(id, type, true, { data: { disposition: 'queued' } });
    }
    if (streaming) return respond(id, type, false, { error: 'Agent is already streaming. Use streamingBehavior to queue the message.' });
    respond(id, type, true, { data: { disposition: 'started' } });
    void turn(command.message);
    return undefined;
  }
  return respond(id, type, false, { error: 'Unknown command: ' + String(type) });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  const parts = buffer.split('\n');
  buffer = parts.pop();
  for (const line of parts) {
    if (line === '') continue;
    const command = JSON.parse(line);
    if (command.type === 'extension_ui_response') { const resolve = dialogs.get(command.id); if (resolve) resolve(command); continue; }
    onCommand(command);
  }
});
process.stdin.on('end', () => {
  if (stubborn) return;
  const finish = () => process.exit(0);
  if (streaming) idleWaiters.push(finish); else finish();
});
`;

/** Writes the fake into `directory` and returns its path, ready to be used as `controller.piBin`. */
export function createFakePi(directory: string): string {
  const path = join(directory, 'fake-pi.mjs');
  writeFileSync(path, FAKE_PI_SOURCE);
  chmodSync(path, EXECUTABLE_MODE);
  return path;
}

/** What the fake recorded about its start, next to the session file. */
export function invocationFile(sessionFile: string): string {
  return `${sessionFile}.invocation.json`;
}
