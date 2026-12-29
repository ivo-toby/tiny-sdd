// The read commands and the setup commands of the daemon, on the real CLI. See CONTRACT.md.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { makeTempDir } from '../testing.js';
import { approveAll, CHANGE_ID, cliCodeOf, contractClient, isolateMachine, makeChangeProject, makeEmptyProject, valueOf } from './contract-rig.js';
import { checkConfig } from '../projects/validate.js';
import { REAL_CLI } from './stub-binary.js';

const client = contractClient();

describe('contract: status, next, phase status and the reports', () => {
  let repo = '';

  before(async () => {
    repo = makeChangeProject();
    await approveAll(client, repo);
    valueOf(await client.changeRegister(repo, CHANGE_ID));
    valueOf(await client.usageRecord(repo, { feature: CHANGE_ID, phase: 'plan', model: 'frontier-x', input: 100, output: 20, cacheRead: 5, cacheWrite: 3, total: 128 }));
  });

  it('status of an empty project has no tasks and no feature', async () => {
    const status = valueOf(await client.status(makeEmptyProject()));
    assert.deepEqual([status.tasks, status.feature], [[], null]);
  });

  it('status lists the tasks with the fields the page reads', async () => {
    const status = valueOf(await client.status(repo));
    assert.equal(status.tasks.length, 6);
    const [first] = status.tasks;
    assert.deepEqual([first?.id, first?.status, first?.feature, first?.approval, first?.review, first?.applied], ['broker-s1', 'pending_approval', CHANGE_ID, null, null, null]);
    assert.ok(first !== undefined && first.allow.length > 0 && first.brief !== '');
    assert.equal(valueOf(await client.status(repo, CHANGE_ID)).feature, CHANGE_ID);
  });

  it('next names the action and the task, and none when there is nothing to do', async () => {
    assert.deepEqual(valueOf(await client.next(repo)).next, { action: 'pending_approval', taskId: 'broker-s1' });
    assert.equal(valueOf(await client.next(makeEmptyProject())).next, null);
  });

  it('phase status prints every phase with its status', async () => {
    const phases = valueOf(await client.phaseStatus(repo, CHANGE_ID));
    assert.equal(phases.feature, CHANGE_ID);
    for (const name of ['specify', 'plan', 'slice', 'implement', 'verify', 'review']) {
      assert.deepEqual([phases.phases[name]?.configured, phases.phases[name]?.status], [false, 'pending'], name);
    }
  });

  it('usage record writes a ledger line and usage report and feature report add it up', async () => {
    for (const report of [valueOf(await client.usageReport(repo, CHANGE_ID)), valueOf(await client.featureReport(repo, CHANGE_ID))]) {
      assert.deepEqual([report.feature, report.accepted, report.stale, report.eligible], [CHANGE_ID, false, true, false]);
      // One phase of eight is recorded, so a total is UNKNOWN and the recorded part is in the known subtotals.
      assert.equal(report.totals.frontier.input, 'UNKNOWN');
      assert.deepEqual([report.totals.frontier.knownSubtotals['input'], report.totals.frontier.knownSubtotals['cacheWrite'], report.totals.frontier.knownSubtotals['totalTokens']], [100, 3, 128]);
      assert.ok(report.totals.frontier.missing.some((line) => line.startsWith('specify:')));
      assert.equal(report.totals.local.input, 'UNKNOWN');
      assert.match(report.generatedAt, /^\d{4}-\d{2}-\d{2}T/u);
    }
  });
});

describe('contract: init, config and models', () => {
  before(isolateMachine);

  it('init writes the config of a folder, with or without a worker', async () => {
    const folder = join(makeTempDir(), 'app');
    mkdirSync(folder);
    assert.deepEqual(valueOf(await client.init(folder)), { configCreated: true, profile: null });
    assert.deepEqual(valueOf(await client.init(folder)), { configCreated: false, profile: null });
    const second = join(makeTempDir(), 'app');
    mkdirSync(second);
    valueOf(await client.init(second, { name: 'coder', provider: 'titan', model: 'titan/x' }));
    assert.deepEqual(valueOf(await client.workers(second)), { coder: { provider: 'titan', model: 'titan/x', isDefault: true } });
  });

  it('config show lists the workers with where each is defined', async () => {
    const repo = makeEmptyProject();
    valueOf(await client.workerSet(repo, { name: 'coder', provider: 'titan', model: 'titan/x' }));
    const config = valueOf(await client.workerConfig(repo));
    assert.equal(config.defaultWorker, 'coder');
    assert.deepEqual(config.workers.map((worker) => [worker.name, worker.type, worker.provider, worker.model, worker.source]), [['coder', 'pi', 'titan', 'titan/x', 'config.json']]);
    assert.deepEqual(config.workers[0]?.limits.timeoutMs.source, 'default');
    assert.equal(typeof config.workers[0].limits.timeoutMs.value, 'number');
    assert.equal(valueOf(await client.workerProfile(repo, 'coder')), null);
  });

  it('models lists the profiles that name a route, and warns when no registry is installed', async () => {
    const options = valueOf(await client.models(makeEmptyProject()));
    assert.ok(options.profiles.length > 0);
    assert.ok(options.profiles.every((profile) => profile.id !== '' && profile.route !== ''));
    assert.ok(options.warnings.some((warning) => warning.includes('no profile registry installed')));
  });

  it('models --route lists the profiles of exactly that model', async () => {
    const repo = makeEmptyProject();
    const [profile] = valueOf(await client.models(repo)).profiles;
    assert.ok(profile !== undefined);
    const found = valueOf(await client.routeProfiles(repo, profile.route));
    assert.ok(found.candidates.some((choice) => choice.id === profile.id));
    assert.deepEqual(valueOf(await client.routeProfiles(repo, 'nobody/has/this-model')).candidates, []);
  });

  it('config validate accepts a good config and names the code of a broken one', async () => {
    const repo = makeEmptyProject();
    assert.deepEqual(await checkConfig(repo, REAL_CLI), { ok: true, value: undefined });
    writeFileSync(join(repo, '.tinysdd', 'config.json'), '{ not json');
    const broken = await checkConfig(repo, REAL_CLI);
    assert.ok(!broken.ok);
    assert.equal(broken.error.code, 'PROJECT_CONFIG_INVALID');
    const refused = await client.run(repo, ['config', 'validate']);
    assert.notEqual(cliCodeOf(refused), '');
  });
});
