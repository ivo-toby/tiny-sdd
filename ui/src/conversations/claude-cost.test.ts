import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ClaudeCostMeter } from './claude-cost.js';
import type { ClaudeTurnUsage } from './claude-outcome.js';
import { claudeStateFile, readSessionCost, readSessionId, writeSessionId } from './claude-state.js';

const SESSION = '11111111-2222-3333-4444-555555555555';
const dirs: string[] = [];

function sessionFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'claude-cost-'));
  dirs.push(dir);
  return join(dir, 'session.jsonl');
}

function usage(totalCostUsd: number | null): ClaudeTurnUsage {
  return { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheCreationTokens: 2, totalCostUsd, turnCostUsd: null, durationMs: 12, numTurns: 1 };
}

/** One turn of a session: the SDK names the session before its result, as the harness sees it. */
function turn(meter: ClaudeCostMeter, file: string, total: number | null): number | null {
  writeSessionId(file, SESSION);
  return meter.turn(usage(total)).turnCostUsd;
}

function near(actual: number | null, expected: number): void {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${String(actual)} is not ${String(expected)}`);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the cost of one Claude turn', () => {
  it('is what the turn added to the running total of the session', () => {
    const file = sessionFile();
    const meter = new ClaudeCostMeter(file);
    near(turn(meter, file, 2.8551881), 2.8551881);
    near(turn(meter, file, 3.0676275), 0.2124394);
    assert.equal(readSessionCost(file), 3.0676275);
  });

  it('goes on from the saved total in a later harness of the same session', () => {
    const file = sessionFile();
    turn(new ClaudeCostMeter(file), file, 3.0676275);
    near(turn(new ClaudeCostMeter(file), file, 4.3531594), 1.2855319);
  });

  it('gives no cost for the first turn of a session whose earlier total was never saved', () => {
    const file = sessionFile();
    writeSessionId(file, SESSION);
    const meter = new ClaudeCostMeter(file);
    assert.equal(turn(meter, file, 4.3531594), null);
    near(turn(meter, file, 4.5), 0.1468406);
  });

  it('takes a total below the saved one as a count that started again', () => {
    const file = sessionFile();
    turn(new ClaudeCostMeter(file), file, 3);
    near(turn(new ClaudeCostMeter(file), file, 0.4), 0.4);
  });

  it('leaves a turn without a cost alone and keeps the saved total', () => {
    const file = sessionFile();
    const meter = new ClaudeCostMeter(file);
    turn(meter, file, 1);
    assert.equal(turn(meter, file, null), null);
    near(turn(meter, file, 1.5), 0.5);
  });

  it('keeps the total when the session id is written again, and ignores a total that is not a number', () => {
    const file = sessionFile();
    turn(new ClaudeCostMeter(file), file, 2);
    writeSessionId(file, SESSION);
    assert.equal(readSessionCost(file), 2);
    writeFileSync(claudeStateFile(file), JSON.stringify({ version: 1, sessionId: SESSION, totalCostUsd: 'much' }));
    assert.equal(readSessionCost(file), undefined);
    assert.equal(readSessionId(file), SESSION);
  });
});
