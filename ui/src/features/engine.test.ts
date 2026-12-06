import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocName } from '../api/feature-contract.js';
import type { Result } from '../result.js';
import { approve, createFeature, register, skipDesign } from './action-ops.js';
import { happyPath, ID, loopState, makeFeatureRig, PROJECT, setScript, target, until, type FeatureRig } from './engine-rig.js';
import { documentView, featureDetail, listFeatures } from './queries.js';
import { startRun } from './run-ops.js';

function value<T>(result: Result<T>): T {
  if (!result.ok) {
    assert.fail(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

async function writeAndApprove(rig: FeatureRig, doc: DocName): Promise<void> {
  value(await startRun(rig.engine, target(doc), {}));
  await until(rig, () => loopState(rig, doc) === 'clean', `the ${doc} to be reviewed clean`);
  const view = value(await documentView(rig.engine, PROJECT, ID, doc));
  assert.equal(view.actions.approve.ok, true);
  assert.notEqual(view.digest, null);
  value(await approve(rig.engine, { ...target(doc), by: 'ivo', digest: view.digest ?? '' }));
}

describe('the document loop, from change new to registered tasks (fake Pi, real CLI)', () => {
  it('writes, reviews and approves brief, design and slices, then registers the tasks', async () => {
    const rig = makeFeatureRig();
    setScript(rig, happyPath(rig));
    const created = value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
    assert.equal(created.stage, 'idea');
    await writeAndApprove(rig, 'brief');
    await writeAndApprove(rig, 'design');
    await writeAndApprove(rig, 'slices');
    const done = value(await register(rig.engine, { projectId: PROJECT, featureId: ID }));
    assert.equal(done.action, 'register');
    assert.ok(done.registered.length > 0);
    const detail = value(await featureDetail(rig.engine, PROJECT, ID));
    assert.equal(detail.summary.stage, 'build');
    assert.equal(detail.documents.brief.state, 'approved');
    assert.equal(detail.registration.complete, true);
    const list = value(await listFeatures(rig.engine, PROJECT));
    const [first] = list.features;
    assert.equal(first?.id, ID);
    assert.equal(first.waits.step, 'run_tasks');
    await rig.engine.close();
  });

  it('skips the design: the CLI skips it, the daemon writes the two stub files, the slices still validate and register', async () => {
    const rig = makeFeatureRig();
    setScript(rig, happyPath(rig, true));
    value(await createFeature(rig.engine, { projectId: PROJECT, id: ID, title: 'Broker recut' }));
    await writeAndApprove(rig, 'brief');
    value(await skipDesign(rig.engine, { projectId: PROJECT, featureId: ID, by: 'ivo', reason: 'the change is small' }));
    const design = value(await documentView(rig.engine, PROJECT, ID, 'design'));
    assert.equal(design.state, 'skipped');
    assert.deepEqual(design.skip?.reason, 'the change is small');
    await writeAndApprove(rig, 'slices');
    assert.ok(value(await register(rig.engine, { projectId: PROJECT, featureId: ID })).registered.length > 0);
    await rig.engine.close();
  });
});
