// `tinysdd change ...` as the daemon runs it, on the real CLI. See CONTRACT.md for the fields and codes.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { isRecord } from '../result.js';
import { CHANGE_SUBCOMMANDS } from './parse-change.js';
import { approveAll, approveDoc, CHANGE_ID, cliCodeOf, contractClient, makeChangeProject, OPERATOR, statusOf, valueOf } from './contract-rig.js';

const DIGEST = /^[0-9a-f]{64}$/u;
const WRONG_DIGEST = 'f'.repeat(64);
const client = contractClient();

describe('contract: change commands', () => {
  let repo = '';

  before(() => {
    repo = makeChangeProject();
  });

  it('change --help names the subcommands the daemon uses', async () => {
    const names = valueOf(await client.changeCommands(repo));
    for (const name of CHANGE_SUBCOMMANDS) {
      assert.ok(names.includes(name), `change --help does not list ${name}`);
    }
  });

  it('change list prints one entry per change with the document states', async () => {
    const entries = valueOf(await client.changeList(repo));
    const entry = entries.find((item) => item.id === CHANGE_ID);
    assert.ok(entry !== undefined);
    assert.deepEqual([entry.valid, entry.stage, entry.next, entry.accepted, entry.error], [true, 'brief', 'approve-brief', false, null]);
    assert.deepEqual(Object.values(entry.documents ?? {}).map((document) => document.state), ['draft', 'draft', 'draft']);
    assert.match(entry.documents?.brief.digest ?? '', DIGEST);
  });

  it('change list keeps a change it cannot read, with the error beside its id', async () => {
    const broken = makeChangeProject({
      prepare: (project) => {
        writeFileSync(join(project, 'changes', CHANGE_ID, 'change.json'), '{ not json');
      },
    });
    const entry = valueOf(await client.changeList(broken)).find((item) => item.id === CHANGE_ID);
    assert.ok(entry !== undefined);
    assert.equal(entry.valid, false);
    assert.equal(entry.documents, null);
    assert.ok(entry.error !== null && entry.error.code !== '' && entry.error.message !== '');
  });

  it('change status prints the three documents with digests, files and what approve would answer', async () => {
    const status = await statusOf(client, repo);
    assert.deepEqual([status.id, status.stage, status.next], [CHANGE_ID, 'brief', 'approve-brief']);
    assert.deepEqual(Object.keys(status.documents), ['brief', 'design', 'slices']);
    for (const document of Object.values(status.documents)) {
      assert.match(document.digest ?? '', DIGEST);
      assert.ok(document.files.length > 0);
      assert.match(document.files[0]?.sha256 ?? '', DIGEST);
    }
    assert.deepEqual(status.documents.brief.approvable, { ok: true });
    assert.deepEqual(status.registration.registered, []);
    assert.equal(status.registration.complete, false);
    assert.equal(status.registration.expected.length, 6);
    assert.equal(status.acceptance, null);
  });

  it('change status says why a document cannot be approved yet', async () => {
    const design = (await statusOf(client, repo)).documents.design.approvable;
    assert.ok(design !== null && !design.ok);
    assert.equal(design.code, 'CHANGE_PREVIOUS_NOT_APPROVED');
    assert.match(design.message, /brief/u);
  });

  it('change new creates a change at stage idea', async () => {
    const created = valueOf(await client.changeNew(repo, 'fresh-one', 'Fresh one'));
    assert.deepEqual(created, { id: 'fresh-one', title: 'Fresh one', stage: 'idea' });
    assert.equal((await statusOf(client, repo, 'fresh-one')).title, 'Fresh one');
  });

  it('change approve records the approval of the digest the operator saw', async () => {
    await approveDoc(client, repo, 'brief');
    const brief = (await statusOf(client, repo)).documents.brief;
    assert.equal(brief.state, 'approved');
    assert.equal(brief.approval?.by, OPERATOR);
    assert.equal(brief.approval.digest, brief.digest);
    assert.deepEqual((await statusOf(client, repo)).documents.design.approvable, { ok: true });
  });

  it('change skip skips the design and register then works without it', async () => {
    const project = makeChangeProject();
    await approveDoc(client, project, 'brief');
    valueOf(await client.changeSkip(project, { id: CHANGE_ID, by: OPERATOR, reason: 'small change' }));
    const design = (await statusOf(client, project)).documents.design;
    assert.equal(design.state, 'skipped');
    assert.equal(design.skip?.reason, 'small change');
    await approveDoc(client, project, 'slices');
    const registered = valueOf(await client.changeRegister(project, CHANGE_ID));
    assert.equal(registered.registered.length, 6);
    assert.equal(registered.stage, 'build');
  });

  it('change register makes a task of every slice and a second call registers nothing new', async () => {
    const project = makeChangeProject();
    await approveAll(client, project);
    const first = valueOf(await client.changeRegister(project, CHANGE_ID));
    assert.deepEqual(first.registered, ['broker-s1', 'broker-s2', 'broker-s3', 'broker-s4', 'broker-s5a', 'broker-s5b']);
    assert.deepEqual([first.alreadyRegistered, first.warnings, first.stage], [[], [], 'build']);
    const again = valueOf(await client.changeRegister(project, CHANGE_ID));
    assert.deepEqual([again.registered, again.alreadyRegistered.length], [[], 6]);
    const status = await statusOf(client, project);
    assert.deepEqual([status.registration.complete, status.stage, status.next], [true, 'build', 'run-tasks']);
  });
});

describe('contract: change errors the daemon or the page handles', () => {
  const repo = makeChangeProject();

  it('CHANGE_NOT_FOUND for a change that does not exist (the daemon turns it into FEATURE_NOT_FOUND)', async () => {
    assert.equal(cliCodeOf(await client.changeStatus(repo, 'no-such-change')), 'CHANGE_NOT_FOUND');
  });

  it('CHANGE_EXISTS when the id is taken (the interview tries the next free id)', async () => {
    assert.equal(cliCodeOf(await client.changeNew(repo, CHANGE_ID, 'Again')), 'CHANGE_EXISTS');
  });

  it('CHANGE_DIGEST_MISMATCH when the document changed after the operator opened it', async () => {
    const result = await client.changeApprove(repo, { id: CHANGE_ID, doc: 'brief', by: OPERATOR, digest: WRONG_DIGEST });
    assert.equal(cliCodeOf(result), 'CHANGE_DIGEST_MISMATCH');
  });

  it('CHANGE_PREVIOUS_NOT_APPROVED when a later document is approved first', async () => {
    const digest = (await statusOf(client, repo)).documents.design.digest ?? '';
    assert.equal(cliCodeOf(await client.changeApprove(repo, { id: CHANGE_ID, doc: 'design', by: OPERATOR, digest })), 'CHANGE_PREVIOUS_NOT_APPROVED');
  });

  it('CHANGE_DOC_NOT_APPROVED when register is asked before every document is approved', async () => {
    assert.equal(cliCodeOf(await client.changeRegister(repo, CHANGE_ID)), 'CHANGE_DOC_NOT_APPROVED');
  });

  it('CHANGE_DOC_STALE when a document changed after its approval, in status and in register', async () => {
    const project = makeChangeProject();
    await approveAll(client, project);
    writeFileSync(join(project, 'changes', CHANGE_ID, 'proposal.md'), '# Brief\n\nEdited after approval.\n');
    assert.equal((await statusOf(client, project)).documents.brief.state, 'stale');
    const refused = await client.changeRegister(project, CHANGE_ID);
    assert.equal(cliCodeOf(refused), 'CHANGE_DOC_STALE');
    const details = !refused.ok && isRecord(refused.error.cli?.details) ? refused.error.cli.details : {};
    assert.deepEqual([details['doc'], details['state']], ['brief', 'stale']);
  });
});
