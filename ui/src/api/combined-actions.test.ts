import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { makeTempDir } from '../testing.js';
import { bearer, errorCode, json, sameOrigin, send, startHarness, touchTasks, type Harness, type Reply } from './harness.js';

const RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';
const APPROVAL = { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T09:30:00.000Z', current: true };
const WRITING = new Set(['task approve', 'task apply', 'task review', 'worker start']);

function state(status: string, extra: Record<string, unknown>): string {
  const task = { id: 'alpha', feature: 'feat-one', brief: 'brief-a.md', dependsOn: [], allow: ['src/a.ts'], status, blockedBy: [], order: 1, dependents: [], ...extra };
  return JSON.stringify({ ok: true, data: { schemaVersion: 1, tasks: [task], next: null } });
}

describe('the one-click routes', () => {
  let h: Harness;
  let folder = '';
  let ticks = 100;

  function projectBecomes(status: string, extra: Record<string, unknown> = {}): void {
    const file = join(folder, `${status}-${String(ticks)}.json`);
    writeFileSync(file, state(status, extra));
    h.stub.set({ replay: { next: file } });
    ticks += 1;
    touchTasks(h.projectPath('alpha'), ticks);
  }

  function post(path: string, body: unknown): Promise<Reply> {
    return send(h, { method: 'POST', path: `/api/projects/alpha/tasks/alpha/${path}`, headers: { ...bearer(), ...sameOrigin(h) }, body: JSON.stringify(body) });
  }

  function writes(): string[] {
    return h.stub
      .calls()
      .map((call) => call.slice(3))
      .filter((call) => WRITING.has(`${call[0] ?? ''} ${call[1] ?? ''}`))
      .map((call) => call.join(' '));
  }

  function data(reply: Reply): Record<string, unknown> {
    const body = json(reply);
    const value = isRecord(body) ? body['data'] : undefined;
    assert.ok(isRecord(value), reply.text);
    return value;
  }

  function error(reply: Reply): Record<string, unknown> {
    const body = json(reply);
    const value = isRecord(body) ? body['error'] : undefined;
    assert.ok(isRecord(value), reply.text);
    return value;
  }

  before(async () => {
    folder = makeTempDir();
    h = await startHarness({ projects: [{ name: 'alpha' }] });
  });
  after(async () => {
    await h.close();
  });
  beforeEach(() => {
    h.stub.set({ failing: {}, mode: 'replay' });
    projectBecomes('pending_approval');
  });

  describe('go', () => {
    it('approves and then starts the worker, and says which steps ran', async () => {
      const before = writes().length;
      const reply = await post('go', { by: 'ivo', reason: 'brief read' });
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(writes().slice(before), ['task approve --id=alpha --by=ivo --reason=brief read', 'worker start --task=alpha']);
      const result = data(reply);
      assert.deepEqual(result['steps'], ['approve', 'start']);
      assert.equal(result['launchId'], 'launch-22222222-2222-2222-2222-222222222222');
    });

    it('shows a failed start as exactly that, with the CLI reason, and the approval stands', async () => {
      h.stub.set({ failing: { 'worker start': 'WORKER_NOT_QUALIFIED' } });
      const before = writes().length;
      const reply = await post('go', { by: 'ivo', reason: 'brief read' });
      assert.equal(reply.status, 422);
      assert.equal(errorCode(reply), 'APPROVED_NOT_STARTED');
      const failure = error(reply);
      assert.equal(failure['message'], 'Approved, but the worker did not start: stub says WORKER_NOT_QUALIFIED');
      assert.deepEqual(failure['cli'], { code: 'WORKER_NOT_QUALIFIED', message: 'stub says WORKER_NOT_QUALIFIED' });
      assert.deepEqual(writes().slice(before), ['task approve --id=alpha --by=ivo --reason=brief read', 'worker start --task=alpha']);
    });

    it('does not approve again on a repeat after that failure; it only starts', async () => {
      h.stub.set({ failing: { 'worker start': 'WORKER_NOT_QUALIFIED' } });
      await post('go', { by: 'ivo', reason: 'brief read' });
      projectBecomes('ready', { approval: APPROVAL });
      h.stub.set({ failing: {} });
      const before = writes().length;
      const reply = await post('go', { by: 'ivo', reason: 'brief read' });
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(writes().slice(before), ['worker start --task=alpha']);
      assert.deepEqual(data(reply)['steps'], ['start']);
    });

    it('still says the approval stands when the start fails again on the repeat', async () => {
      projectBecomes('ready', { approval: APPROVAL });
      h.stub.set({ failing: { 'worker start': 'WORKER_BUSY' } });
      const reply = await post('go', { by: 'ivo', reason: 'x' });
      assert.equal(errorCode(reply), 'APPROVED_NOT_STARTED');
    });

    it('answers a refused approval as the CLI printed it and starts nothing', async () => {
      h.stub.set({ failing: { 'task approve': 'APPROVAL_STALE' } });
      const before = writes().length;
      const reply = await post('go', { by: 'ivo', reason: 'x' });
      assert.equal(errorCode(reply), 'TINYSDD_ERROR');
      assert.deepEqual(writes().slice(before), ['task approve --id=alpha --by=ivo --reason=x']);
    });

    it('asks again for approval when the approval is no longer current', async () => {
      projectBecomes('stale_approval', { approval: { ...APPROVAL, current: false } });
      const before = writes().length;
      await post('go', { by: 'ivo', reason: 'again' });
      assert.equal(writes().slice(before)[0], 'task approve --id=alpha --by=ivo --reason=again');
    });

    it('runs two clicks at once one after the other', async () => {
      const before = writes().length;
      const first = post('go', { by: 'ivo', reason: 'twice' });
      const second = post('go', { by: 'ivo', reason: 'twice' });
      // The stub keeps replaying "pending approval" until the test says otherwise; the second request must still wait for the first.
      const replies = await Promise.all([first, second]);
      assert.equal(replies[0].status, 200);
      const sent = writes().slice(before);
      assert.equal(sent.filter((line) => line.startsWith('worker start')).length >= 1, true);
      assert.equal(sent[0], 'task approve --id=alpha --by=ivo --reason=twice');
      assert.equal(sent[1], 'worker start --task=alpha');
    });

    it('needs a name and a note, and passes a worker name on', async () => {
      assert.equal((await post('go', { by: 'ivo' })).status, 400);
      assert.equal((await post('go', { reason: 'x' })).status, 400);
      assert.equal((await post('go', { by: 'ivo', reason: 'x', worker: '--evil' })).status, 400);
      const before = writes().length;
      await post('go', { by: 'ivo', reason: 'x', worker: 'qwen' });
      assert.equal(writes().slice(before)[1], 'worker start --task=alpha --worker=qwen');
    });
  });

  describe('ok', () => {
    function reportFolder(): void {
      const dir = join(h.projectPath('alpha'), 'docs', 'reviews', 'alpha');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'round-1.md'), '# round 1\n');
      writeFileSync(join(dir, 'round-2.md'), '# round 2\n');
    }

    it('applies the run and records accepted with the newest review report as evidence', async () => {
      reportFolder();
      projectBecomes('ready', { approval: APPROVAL });
      const before = writes().length;
      const reply = await post('ok', { by: 'ivo', runId: RUN });
      assert.equal(reply.status, 200, reply.text);
      assert.deepEqual(writes().slice(before), [`task apply --id=alpha --run=${RUN} --by=ivo`, 'task review --id=alpha --verdict=accepted --evidence=docs/reviews/alpha/round-2.md --by=ivo']);
      assert.deepEqual(data(reply)['steps'], ['apply', 'review']);
    });

    it('uses a file the operator names as the evidence, as given', async () => {
      projectBecomes('ready', { approval: APPROVAL });
      const before = writes().length;
      const reply = await post('ok', { by: 'ivo', runId: RUN, evidence: 'notes/mine.md' });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(writes().slice(before)[1], 'task review --id=alpha --verdict=accepted --evidence=notes/mine.md --by=ivo');
    });

    it('says the files are in the project when the record fails, and a repeat does not apply twice', async () => {
      reportFolder();
      projectBecomes('ready', { approval: APPROVAL });
      h.stub.set({ failing: { 'task review': 'INVALID_EVIDENCE' } });
      const reply = await post('ok', { by: 'ivo', runId: RUN });
      assert.equal(errorCode(reply), 'APPLIED_NOT_ACCEPTED');
      assert.equal(error(reply)['message'], 'The files are in your project, but your OK was not recorded: stub says INVALID_EVIDENCE');
      projectBecomes('ready', { approval: APPROVAL, applied: { runId: RUN, appliedAt: '2026-12-01T10:06:00.000Z', files: 2 } });
      h.stub.set({ failing: {} });
      const before = writes().length;
      const again = await post('ok', { by: 'ivo', runId: RUN });
      assert.equal(again.status, 200, again.text);
      assert.deepEqual(writes().slice(before), ['task review --id=alpha --verdict=accepted --evidence=docs/reviews/alpha/round-2.md --by=ivo']);
      assert.deepEqual(data(again)['steps'], ['review']);
    });

    it('passes a refused apply through and records nothing', async () => {
      reportFolder();
      projectBecomes('ready', { approval: APPROVAL });
      h.stub.set({ failing: { 'task apply': 'RUN_NOT_APPLIABLE' } });
      const before = writes().length;
      const reply = await post('ok', { by: 'ivo', runId: RUN });
      assert.equal(errorCode(reply), 'TINYSDD_ERROR');
      assert.deepEqual(writes().slice(before), [`task apply --id=alpha --run=${RUN} --by=ivo`]);
    });

    it('records the review alone when no run is named (an applied or stale task)', async () => {
      reportFolder();
      projectBecomes('stale', { approval: APPROVAL });
      const before = writes().length;
      await post('ok', { by: 'ivo' });
      assert.deepEqual(
        writes().slice(before).map((line) => line.split(' ')[1]),
        ['review'],
      );
    });
  });

  describe('without review notes', () => {
    it('writes a short note under docs/reviews when ok has no report and no named file', async () => {
      rmSync(join(h.projectPath('alpha'), 'docs'), { recursive: true, force: true });
      projectBecomes('ready', { approval: APPROVAL });
      const before = writes().length;
      const reply = await post('ok', { by: 'ivo', runId: RUN });
      assert.equal(reply.status, 200, reply.text);
      const sent = writes().slice(before);
      assert.equal(sent[0], `task apply --id=alpha --run=${RUN} --by=ivo`);
      const match = /^task review --id=alpha --verdict=accepted --evidence=(docs\/reviews\/alpha\/operator-[^ ]+\.md) --by=ivo$/u.exec(sent[1] ?? '');
      assert.ok(match?.[1] !== undefined && match[1] !== '', sent[1]);
      const text = readFileSync(join(h.projectPath('alpha'), match[1]), 'utf8');
      assert.match(text, /From ivo/u);
      assert.match(text, /Verdict: accepted/u);
    });

    it('writes a note when the review form leaves the evidence file blank', async () => {
      rmSync(join(h.projectPath('alpha'), 'docs'), { recursive: true, force: true });
      projectBecomes('ready', { approval: APPROVAL });
      const before = writes().length;
      const reply = await post('review', { verdict: 'revision', by: 'ivo' });
      assert.equal(reply.status, 200, reply.text);
      const sent = writes().slice(before);
      const match = /^task review --id=alpha --verdict=revision --evidence=(docs\/reviews\/alpha\/operator-[^ ]+\.md) --by=ivo$/u.exec(sent[0] ?? '');
      assert.ok(match?.[1] !== undefined && match[1] !== '', sent[0]);
      const text = readFileSync(join(h.projectPath('alpha'), match[1]), 'utf8');
      assert.match(text, /Verdict: revision/u);
    });
  });

  describe('send-back', () => {
    const body = { by: 'ivo', remark: 'Please keep the old flag.', runId: RUN };

    it('writes the remark under docs/reviews, records a revision with it and starts the worker on the run', async () => {
      projectBecomes('ready', { approval: APPROVAL });
      const before = writes().length;
      const reply = await post('send-back', body);
      assert.equal(reply.status, 200, reply.text);
      const sent = writes().slice(before);
      assert.equal(sent.length, 2);
      const match = /^task review --id=alpha --verdict=revision --evidence=(docs\/reviews\/alpha\/operator-[^ ]+\.md) --by=ivo$/u.exec(sent[0] ?? '');
      assert.ok(match?.[1] !== undefined && match[1] !== '', sent[0]);
      assert.equal(sent[1], `worker start --task=alpha --base-run=${RUN}`);
      const text = readFileSync(join(h.projectPath('alpha'), match[1]), 'utf8');
      assert.match(text, /Please keep the old flag\./u);
      assert.match(text, /From ivo/u);
      assert.deepEqual(data(reply)['steps'], ['review', 'start']);
      assert.equal(existsSync(join(h.projectPath('alpha'), '.tinysdd', 'docs')), false, 'nothing is written under .tinysdd');
    });

    it('shows a failed start as sent back but not started', async () => {
      projectBecomes('ready', { approval: APPROVAL });
      h.stub.set({ failing: { 'worker start': 'WORKER_BUSY' } });
      const reply = await post('send-back', body);
      assert.equal(errorCode(reply), 'SENT_BACK_NOT_STARTED');
      assert.equal(error(reply)['message'], 'Sent back, but the worker did not start: stub says WORKER_BUSY');
    });

    it('passes a refused verdict through', async () => {
      projectBecomes('ready', { approval: APPROVAL });
      h.stub.set({ failing: { 'task review': 'APPROVAL_STALE' } });
      const before = writes().length;
      const reply = await post('send-back', body);
      assert.equal(errorCode(reply), 'TINYSDD_ERROR');
      assert.equal(writes().slice(before).length, 1);
    });

    it('needs a remark and a run, and refuses a task id that cannot be a folder name', async () => {
      assert.equal((await post('send-back', { by: 'ivo', runId: RUN })).status, 400);
      assert.equal((await post('send-back', { by: 'ivo', remark: '  ', runId: RUN })).status, 400);
      assert.equal((await post('send-back', { by: 'ivo', remark: 'x' })).status, 400);
      assert.equal((await post('send-back', { by: 'ivo', remark: 'x'.repeat(4001), runId: RUN })).status, 400);
      const odd = await send(h, { method: 'POST', path: '/api/projects/alpha/tasks/a..b/send-back', headers: { ...bearer(), ...sameOrigin(h) }, body: JSON.stringify(body) });
      assert.notEqual(odd.status, 200);
    });
  });

  it('is refused without a session or the same Origin, like every action', async () => {
    for (const path of ['go', 'ok', 'send-back']) {
      const url = `/api/projects/alpha/tasks/alpha/${path}`;
      assert.equal((await send(h, { method: 'POST', path: url, headers: sameOrigin(h), body: '{}' })).status, 401, `${path} without a session`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' })).status, 403, `${path} foreign Origin`);
      assert.equal((await send(h, { method: 'POST', path: url, headers: { ...bearer(), ...sameOrigin(h), host: 'evil.example' }, body: '{}' })).status, 421, `${path} foreign Host`);
    }
  });
});
