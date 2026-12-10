import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CardSpec } from './card-spec.js';
import { listEntries } from './parts-list-model.js';
import { launch, reviewed, reviewLoop, reviewSettings, task, view } from './test-fixtures.js';

const APPROVAL = { by: 'ivo', reason: 'ok', approvedAt: '2026-12-01T09:00:00.000Z', current: true };
const READY = { approval: APPROVAL };

function spec(taskId: string | null, tag = 'YOUR TURN'): CardSpec {
  return { key: taskId ?? 'feature', taskId, anchor: `card-${taskId ?? 'feature'}`, tag, heading: 'h', subject: null, intro: null, steps: [], problem: null, left: [], right: null, buttons: [], identity: null, details: [], command: '', sendBack: null };
}

const shape = (entries: ReturnType<typeof listEntries>): string[] => entries.map((entry) => `${entry.id}:${entry.kind}`);

describe('listEntries: the list under the board', () => {
  it('keeps every part that is not done in the order the parts run, whatever it is doing', () => {
    const tasks = [
      task('A', { order: 1, status: 'accepted' }),
      task('B', { ...READY, order: 2 }),
      task('C', { ...READY, order: 3, status: 'pending_approval' }),
      task('D', { order: 4, status: 'blocked', blockedBy: ['B'] }),
    ];
    const v = view({ tasks, launches: [launch('B', { runId: 'r-1' })] });
    assert.deepEqual(shape(listEntries(v, [spec('C'), spec('D', 'BLOCKED')])), ['B:working', 'C:card', 'D:waiting']);
  });

  it('puts the same part in the same place when it goes from working to waiting for the operator', () => {
    const tasks = [task('A', { ...READY, order: 1 }), task('B', { ...READY, order: 2, status: 'pending_approval' })];
    const during = listEntries(view({ tasks, launches: [launch('A', { runId: 'r-1' })] }), [spec('B')]);
    const after = listEntries(view({ tasks }), [spec('A'), spec('B')]);
    assert.deepEqual(shape(during), ['A:working', 'B:card']);
    assert.deepEqual(shape(after), ['A:card', 'B:card']);
  });

  it('says what a waiting part waits for, in the words of the board, and lists a part the reviewer will start on', () => {
    const blocked = task('D', { order: 1, status: 'blocked', blockedBy: ['B'] });
    const [entry] = listEntries(view({ tasks: [blocked] }), []);
    assert.equal(entry?.kind === 'waiting' ? entry.note : null, 'needs B first');
    const t = task('A', READY);
    const finished = launch('A', { state: 'finished', outcome: 'completed', runId: 'r', finishedAt: '2026-12-01T10:05:00.000Z' });
    const soon = listEntries(reviewed(reviewSettings(), [], { tasks: [t], launches: [finished] }), []);
    assert.equal(soon[0]?.kind === 'waiting' ? soon[0].note : null, 'the reviewer starts soon');
  });

  it('shows a working reviewer, and ends with the cards that belong to no part', () => {
    const t = task('A', READY);
    const v = reviewed(reviewSettings(), [reviewLoop('A', 'reviewing')], { tasks: [t] });
    assert.deepEqual(shape(listEntries(v, [spec(null)])), ['A:working', 'feature:card']);
  });

  it('is empty when every part is done', () => {
    assert.deepEqual(listEntries(view({ tasks: [task('A', { status: 'accepted' })] }), []), []);
  });
});
