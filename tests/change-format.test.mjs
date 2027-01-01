import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import {
  MAX_ARTIFACT_FILE_BYTES,
  buildRegistrationPlan,
  parseApprovedBriefSections,
  parseChangeDocument,
  parseDeltaDocument,
  parseSliceDocument,
  validateChange,
} from '../src/change-format.mjs';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURE = join(REPO, 'examples', 'artifact-format');
const CANONICAL_TMP = await realpath(tmpdir());

async function fixtureProject() {
  const root = await mkdtemp(join(CANONICAL_TMP, 'tinysdd-format-'));
  await cp(FIXTURE, join(root, 'examples', 'artifact-format'), { recursive: true });
  return root;
}

async function cleanup(root) {
  await rm(root, { recursive: true, force: true });
}

function changeValue(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'change',
    proposal: 'changes/change/proposal.md',
    design: 'changes/change/design.md',
    specDeltas: ['changes/change/deltas/spec.json'],
    slices: ['changes/change/slices/one/slice.json'],
    budget: { maxImplementationFiles: 2, maxSliceTestFiles: 1, maxCompiledContextBytes: 65536 },
    featureTests: ['tests/feature.test.mjs'],
    featureChecks: 'changes/change/feature-checks.json',
    integration: [{ id: 'entrypoint', requirementIds: ['req'], entrypoints: ['src/entry.mjs'], wiringSlice: 'one', testPaths: ['tests/feature.test.mjs'], checkIds: ['feature'] }],
    ...overrides,
  };
}

test('parsers reject unknown keys, unsafe paths, duplicate paths, and malformed deltas', () => {
  const value = changeValue();
  assert.throws(() => parseChangeDocument(JSON.stringify({ ...value, extra: true })), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseChangeDocument(JSON.stringify({ ...value, proposal: '../proposal.md' })), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseChangeDocument(JSON.stringify({ ...value, slices: [...value.slices, value.slices[0]] })), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseDeltaDocument(JSON.stringify({ schemaVersion: 1, spec: 'specs/x.md', baseSha256: null, changes: [{ operation: 'remove', id: 'req', text: null }] })), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseSliceDocument(JSON.stringify({ schemaVersion: 1, id: 'one', brief: 'a.md', context: 'a.json', checks: 'a.json', implementationFiles: [], sliceTests: ['a.test.mjs'], protect: [], interfaces: ['a.mjs'], dependsOn: [], budget: { maxImplementationFiles: null, maxSliceTestFiles: null, maxCompiledContextBytes: null }, openDecisions: [], testReview: { schemaVersion: 1, workflow: 'slice-tests', criteria: [] } })), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseSliceDocument(JSON.stringify({ schemaVersion: 1, id: 'one', brief: 'a.md', context: 'a.json', checks: 'a.json', implementationFiles: ['src/shared.mjs'], sliceTests: ['src/shared.mjs'], protect: [], interfaces: ['a.mjs'], dependsOn: [], budget: { maxImplementationFiles: null, maxSliceTestFiles: null, maxCompiledContextBytes: null }, openDecisions: [], testReview: { schemaVersion: 1, workflow: 'slice-tests', criteria: [{ id: 'c', requirementIds: ['req'], question: 'Assess.', interfaces: ['a.mjs'], testPaths: ['src/shared.mjs'] }] } })), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseChangeDocument(JSON.stringify({ ...value, proposal: '.env' })), { code: 'ARTIFACT_CREDENTIAL_PATH' });
});

test('approved brief sections parse as strict JSON blocks', () => {
  const text = [
    '# Brief',
    '',
    '## Slice test review contract',
    '',
    '```json',
    '{"schemaVersion":1,"workflow":"slice-tests","criteria":[{"id":"c","requirementIds":["req"],"question":"Assess it.","interfaces":["src/entry.mjs"],"testPaths":["tests/one.test.mjs"]}]}',
    '```',
    '',
    '## Approved slice requirements',
    '',
    '```json',
    '[{"spec":"specs/x.md","baseSha256":null,"operation":"add","id":"req","text":"A rule."}]',
    '```',
  ].join('\n');
  const parsed = parseApprovedBriefSections(text);
  assert.equal(parsed.testReview.criteria[0].id, 'c');
  assert.equal(parsed.requirements[0].id, 'req');
  assert.throws(() => parseApprovedBriefSections(text.replace('```json', '```text')), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.deepEqual(parseApprovedBriefSections(`~~~text with backticks \`${'`'}\n## Slice test review contract\n~~~\n${text}`), parsed);
  assert.throws(() => parseApprovedBriefSections(`~~~text\n${text}\n~~~`), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseApprovedBriefSections(`~~~\n## Slice test review contract\n\`\`\`\n${text}\n~~~`), { code: 'ARTIFACT_FORMAT_INVALID' });
  assert.throws(() => parseApprovedBriefSections([
    text,
    '## Slice test review contract',
    '',
    '```json',
    '{"schemaVersion":1,"workflow":"slice-tests","criteria":[{"id":"c","requirementIds":["req"],"question":"Assess it.","interfaces":["src/entry.mjs"],"testPaths":["tests/one.test.mjs"]}]}',
    '```',
  ].join('\n')), { code: 'ARTIFACT_FORMAT_INVALID' });
  const fencedHeading = [
    '# Brief',
    '',
    '```text',
    '## Slice test review contract',
    '## Approved slice requirements',
    '```',
    '',
    text.slice(text.indexOf('## Slice test review contract')),
  ].join('\n');
  assert.equal(parseApprovedBriefSections(fencedHeading).requirements[0].id, 'req');
});

test('known credential paths and UTF-8 BOMs are refused before ordinary reads', async () => {
  const root = await fixtureProject();
  try {
    const contextPath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/context.json');
    const context = JSON.parse(await readFile(contextPath, 'utf8'));
    context.resources[0].path = 'credentials.json';
    await writeFile(contextPath, JSON.stringify(context));
    await assert.rejects(validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json'), { code: 'ARTIFACT_CREDENTIAL_PATH' });
  } finally {
    await cleanup(root);
  }

  const bomRoot = await fixtureProject();
  try {
    const proposal = join(bomRoot, 'examples/artifact-format/changes/broker-recut/proposal.md');
    await writeFile(proposal, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# proposal\n')]));
    await assert.rejects(validateChange(bomRoot, 'examples/artifact-format/changes/broker-recut/change.json'), { code: 'ARTIFACT_UTF8_BOM' });
  } finally {
    await cleanup(bomRoot);
  }
});

test('a new slice may not allow review evidence, but a registered one keeps it with a warning (#301)', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const original = JSON.parse(await readFile(slicePath, 'utf8'));
    const changePath = 'examples/artifact-format/changes/broker-recut/change.json';
    const withAllow = (path) => JSON.stringify({ ...original, implementationFiles: [...original.implementationFiles, path] });
    // A new slice (no registered task) is refused.
    await writeFile(slicePath, withAllow('docs/reviews/s1.md'));
    await assert.rejects(validateChange(root, changePath), { code: 'REVIEW_PATH_IN_SLICE', message: /docs\/reviews\/s1\.md/u });
    await writeFile(slicePath, withAllow('Docs/Reviews/s1.md'));
    await assert.rejects(validateChange(root, changePath), { code: 'REVIEW_PATH_IN_SLICE' });
    // The controller-state folder is refused by the descriptor parser, as before.
    await writeFile(slicePath, withAllow('.tinysdd/tasks/s1.md'));
    await assert.rejects(validateChange(root, changePath), { code: 'ARTIFACT_FORMAT_INVALID' });
    // A slice already registered with the entry keeps it: validation warns and says how to fix it.
    await mkdir(join(root, '.tinysdd', 'runs'), { recursive: true });
    await writeFile(join(root, '.tinysdd', 'runs', 'controller.json'), JSON.stringify({ schemaVersion: 1, tasks: { 'broker-s1': { id: 'broker-s1', feature: 'broker-recut', allow: ['docs/reviews/s1.md'] } } }));
    await writeFile(slicePath, withAllow('docs/reviews/s1.md'));
    const validated = await validateChange(root, changePath);
    assert.ok(validated.warnings.some((warning) => warning.code === 'REVIEW_PATH_IN_SLICE' && /task update --allow/u.test(warning.message)), JSON.stringify(validated.warnings));
    await writeFile(slicePath, JSON.stringify(original));
  } finally {
    await cleanup(root);
  }
});

test('fixture validates with a topological plan and ordinary create-modify runtime scope', async () => {
  const root = await fixtureProject();
  try {
    const result = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.deepEqual(result.slicesInOrder.map((slice) => slice.value.id), ['broker-s1', 'broker-s2', 'broker-s3', 'broker-s4', 'broker-s5a', 'broker-s5b']);
    assert.equal(result.readiness.ready, true);
    assert.deepEqual(result.runtimeScope, { mode: 'ordinary-create-modify', ordinaryCreateModify: true, deletions: false });
    assert.deepEqual(result.registrationPlan[0].allow, ['examples/artifact-format/src/s1-errors.mjs', 'examples/artifact-format/tests/s1-errors.test.mjs']);
    assert.equal(result.preparationIdentity.descriptorSetSha256.length, 64);
    await assert.rejects(readFile(join(root, '.tinysdd', 'runs', 'controller.json')), { code: 'ENOENT' });
  } finally {
    await cleanup(root);
  }
});

test('.env.example is a valid implementation file; real env files are refused', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const original = JSON.parse(await readFile(slicePath, 'utf8'));
    const changePath = 'examples/artifact-format/changes/broker-recut/change.json';
    for (const [name, code] of [['.env.example', null], ['.env', 'ARTIFACT_CREDENTIAL_PATH'], ['.env.local', 'ARTIFACT_CREDENTIAL_PATH'], ['.env.production', 'ARTIFACT_CREDENTIAL_PATH']]) {
      const path = `examples/artifact-format/${name}`;
      await writeFile(join(root, path), 'KEY=\n');
      await writeFile(slicePath, JSON.stringify({ ...original, implementationFiles: [...original.implementationFiles, path] }));
      if (code) await assert.rejects(validateChange(root, changePath), { code }, name);
      else await validateChange(root, changePath);
    }
  } finally {
    await cleanup(root);
  }
});

test('file-count budgets and planned ownership overlaps are warnings', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.implementationFiles.push('examples/artifact-format/src/s1-extra.mjs');
    await writeFile(join(root, 'examples/artifact-format/src/s1-extra.mjs'), 'export const extra = true;\n');
    await writeFile(slicePath, JSON.stringify(slice));
    const changePath = join(root, 'examples/artifact-format/changes/broker-recut/change.json');
    const change = JSON.parse(await readFile(changePath, 'utf8'));
    change.budget.maxImplementationFiles = 1;
    await writeFile(changePath, JSON.stringify(change));
    const first = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.ok(first.warnings.some((warning) => warning.code === 'IMPLEMENTATION_SIZING_EXCEEDED'));
    const secondPath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s2/slice.json');
    const second = JSON.parse(await readFile(secondPath, 'utf8'));
    second.implementationFiles = ['examples/artifact-format/src/s1-extra.mjs'];
    await writeFile(secondPath, JSON.stringify(second));
    const result = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.ok(result.warnings.some((warning) => warning.code === 'EXPECTED_OUTPUT_OWNERSHIP_OVERLAP'));
  } finally {
    await cleanup(root);
  }
});

test('a slice citing a file another slice may modify gets an advisory warning', async () => {
  const root = await fixtureProject();
  try {
    const changePath = 'examples/artifact-format/changes/broker-recut/change.json';
    const before = await validateChange(root, changePath);
    assert.ok(!before.warnings.some((warning) => warning.code === 'CITED_FILE_MODIFIED_BY_SLICE'));
    const secondPath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s2/slice.json');
    const second = JSON.parse(await readFile(secondPath, 'utf8'));
    second.implementationFiles.push('examples/artifact-format/src/entrypoint.mjs');
    await writeFile(secondPath, JSON.stringify(second));
    const result = await validateChange(root, changePath);
    const warnings = result.warnings.filter((warning) => warning.code === 'CITED_FILE_MODIFIED_BY_SLICE');
    assert.deepEqual(warnings.map((warning) => warning.details.sliceId), ['broker-s1', 'broker-s3', 'broker-s4', 'broker-s5a', 'broker-s5b']);
    assert.ok(warnings.every((warning) => warning.details.path === 'examples/artifact-format/src/entrypoint.mjs' && warning.details.modifiedBy === 'broker-s2'));
    assert.equal(result.readiness.ready, before.readiness.ready);
  } finally {
    await cleanup(root);
  }
});

test('TypeScript slice without a typecheck check warns, and a typecheck check clears it', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.implementationFiles.push('examples/artifact-format/src/s1-ts.ts');
    await writeFile(join(root, 'examples/artifact-format/src/s1-ts.ts'), 'export const ts = true;\n');
    await writeFile(slicePath, JSON.stringify(slice));
    const changePath = 'examples/artifact-format/changes/broker-recut/change.json';
    const first = await validateChange(root, changePath);
    const firstWarning = first.warnings.find((warning) => warning.code === 'TS_NO_TYPECHECK');
    assert.ok(firstWarning, 'expected a TS_NO_TYPECHECK warning');
    assert.match(firstWarning.message, /tsc --noEmit/u);
    const checksPath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/checks.json');
    const checks = JSON.parse(await readFile(checksPath, 'utf8'));
    checks.checks.push({ id: 'typecheck', argv: ['node', 'node_modules/typescript/bin/tsc', '--noEmit'] });
    await writeFile(checksPath, JSON.stringify(checks));
    const second = await validateChange(root, changePath);
    assert.ok(!second.warnings.some((warning) => warning.code === 'TS_NO_TYPECHECK'));
  } finally {
    await cleanup(root);
  }
});

test('a wrapper check that declares covers typecheck clears TS_NO_TYPECHECK', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.implementationFiles.push('examples/artifact-format/src/s1-ts.ts');
    await writeFile(join(root, 'examples/artifact-format/src/s1-ts.ts'), 'export const ts = true;\n');
    await writeFile(slicePath, JSON.stringify(slice));
    const changePath = 'examples/artifact-format/changes/broker-recut/change.json';
    const checksPath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/checks.json');
    const checks = JSON.parse(await readFile(checksPath, 'utf8'));
    checks.checks[0].argv = ['node', 'examples/artifact-format/slice-check.mjs', ...checks.checks[0].argv.slice(1)];
    await writeFile(checksPath, JSON.stringify(checks));
    const undeclared = await validateChange(root, changePath);
    const warning = undeclared.warnings.find((item) => item.code === 'TS_NO_TYPECHECK');
    assert.ok(warning, 'a wrapper without a declaration still warns');
    assert.match(warning.message, /"covers": \["typecheck"\]/u);
    checks.checks[0].covers = ['typecheck'];
    await writeFile(checksPath, JSON.stringify(checks));
    const declared = await validateChange(root, changePath);
    assert.ok(!declared.warnings.some((item) => item.code === 'TS_NO_TYPECHECK'));
  } finally {
    await cleanup(root);
  }
});

test('protected preparation overlap and compiled context budget remain hard failures', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.implementationFiles = ['examples/artifact-format/tests/feature-integration.test.mjs'];
    await writeFile(slicePath, JSON.stringify(slice));
    await assert.rejects(validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json'), { code: 'OUTPUT_PREPARATION_OVERLAP' });
    const clean = await fixtureProject();
    try {
      const changePath = join(clean, 'examples/artifact-format/changes/broker-recut/change.json');
      const change = JSON.parse(await readFile(changePath, 'utf8'));
      change.budget.maxCompiledContextBytes = 1;
      await writeFile(changePath, JSON.stringify(change));
      await assert.rejects(validateChange(clean, 'examples/artifact-format/changes/broker-recut/change.json'), { code: 'CONTEXT_BUDGET_EXCEEDED' });
    } finally {
      await cleanup(clean);
    }
  } finally {
    await cleanup(root);
  }
});

test('a protected file that no slice cites as an interface is recorded as existing', async () => {
  const root = await fixtureProject();
  try {
    await writeFile(join(root, 'examples/artifact-format/protected-only.txt'), 'kept as it is\n');
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.protect.push('examples/artifact-format/protected-only.txt');
    await writeFile(slicePath, JSON.stringify(slice));
    const result = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    const entry = result.registrationPlan.flatMap((plan) => plan.preparation).find((item) => item.path === 'examples/artifact-format/protected-only.txt');
    assert.equal(entry.exists, true);
    assert.equal(entry.bytes, 14);
  } finally {
    await cleanup(root);
  }
});

test('cited caller sources remain writable when they are not protected inputs', async () => {
  const root = await fixtureProject();
  try {
    const slicePath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.implementationFiles.push('examples/artifact-format/src/entrypoint.mjs');
    await writeFile(slicePath, JSON.stringify(slice));
    const result = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.equal(result.readiness.ready, true);
    assert.ok(result.registrationPlan.find((plan) => plan.id === 'broker-s1').allow.includes('examples/artifact-format/src/entrypoint.mjs'));
    assert.equal(result.files.has('examples/artifact-format/src/entrypoint.mjs'), false);
    assert.ok(result.sourceSnapshots.some((snapshot) => snapshot.path === 'examples/artifact-format/src/entrypoint.mjs'));
  } finally {
    await cleanup(root);
  }
});

test('integration tests may be split across referenced checks, but unreferenced coverage is not enough', async () => {
  const root = await fixtureProject();
  try {
    const changePath = join(root, 'examples/artifact-format/changes/broker-recut/change.json');
    const checksPath = join(root, 'examples/artifact-format/changes/broker-recut/feature-checks.json');
    const change = JSON.parse(await readFile(changePath, 'utf8'));
    const checks = JSON.parse(await readFile(checksPath, 'utf8'));
    const first = change.featureTests[0];
    const second = 'examples/artifact-format/tests/feature-wiring.test.mjs';
    change.featureTests = [first, second];
    checks.checks = [
      { id: 'feature-a', argv: ['node', first], timeoutMs: 120000, criteria: ['C1'] },
      { id: 'feature-b', argv: ['node', second], timeoutMs: 120000, criteria: ['C1'] },
    ];
    change.integration[0].testPaths = [first, second];
    change.integration[0].checkIds = ['feature-a', 'feature-b'];
    await writeFile(changePath, JSON.stringify(change));
    await writeFile(checksPath, JSON.stringify(checks));
    assert.equal((await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json')).readiness.ready, true);

    checks.checks.push({ id: 'feature-unused', argv: ['node', second], timeoutMs: 120000, criteria: ['C1'] });
    change.integration[0].checkIds = ['feature-a'];
    await writeFile(changePath, JSON.stringify(change));
    await writeFile(checksPath, JSON.stringify(checks));
    const result = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.ok(result.readiness.issues.some((issue) => issue.code === 'INTEGRATION_TEST_NOT_CHECKED' && issue.message.includes(second)));
  } finally {
    await cleanup(root);
  }
});

test('bounded descriptor reads refuse oversized and symlinked inputs before parsing', async () => {
  const root = await fixtureProject();
  try {
    const proposal = join(root, 'examples/artifact-format/changes/broker-recut/proposal.md');
    await writeFile(proposal, Buffer.alloc(MAX_ARTIFACT_FILE_BYTES + 1, 65));
    await assert.rejects(validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json'), { code: 'ARTIFACT_READ_LIMIT' });
    const clean = await fixtureProject();
    try {
      const target = join(clean, 'examples/artifact-format/changes/broker-recut/proposal.md');
      const outside = join(clean, 'outside.md');
      await writeFile(outside, '# outside\n');
      await rm(target);
      await symlink(outside, target);
      await assert.rejects(validateChange(clean, 'examples/artifact-format/changes/broker-recut/change.json'), { code: 'SYMLINK_PATH' });
    } finally {
      await cleanup(clean);
    }
  } finally {
    await cleanup(root);
  }
});

test('buildRegistrationPlan is read-only and reports preparation identity', async () => {
  const root = await fixtureProject();
  try {
    const before = await readFile(join(root, 'examples/artifact-format/changes/broker-recut/change.json'), 'utf8');
    const plan = await buildRegistrationPlan(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.equal(plan.registrationPlan.length, 6);
    assert.deepEqual(plan.runtimeScope, { mode: 'ordinary-create-modify', ordinaryCreateModify: true, deletions: false });
    assert.equal(await readFile(join(root, 'examples/artifact-format/changes/broker-recut/change.json'), 'utf8'), before);
    await assert.rejects(readFile(join(root, '.tinysdd', 'runs', 'controller.json')), { code: 'ENOENT' });
  } finally {
    await cleanup(root);
  }
});

test('a slice may declare several named checks, each slice test covered by at least one', async () => {
  const root = await fixtureProject();
  try {
    const checksPath = join(root, 'examples/artifact-format/changes/broker-recut/slices/s1/checks.json');
    const testPath = 'examples/artifact-format/tests/s1-errors.test.mjs';
    const checks = JSON.parse(await readFile(checksPath, 'utf8'));
    checks.checks = [
      { id: 's1-tests', argv: ['node', testPath], timeoutMs: 120000, criteria: ['C1'] },
      { id: 's1-lint', argv: ['node', 'examples/artifact-format/lint.mjs', testPath], timeoutMs: 30000 },
    ];
    await writeFile(checksPath, JSON.stringify(checks));
    const result = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.equal(result.readiness.ready, true);
    const slice = result.slices.find((item) => item.value.id === 'broker-s1');
    assert.deepEqual(slice.parsedChecks.checks.map((check) => check.id), ['s1-tests', 's1-lint']);

    checks.checks = [{ id: 's1-lint', argv: ['node', 'examples/artifact-format/lint.mjs', 'examples/artifact-format/src/s1-errors.mjs'], timeoutMs: 30000 }];
    await writeFile(checksPath, JSON.stringify(checks));
    const uncovered = await validateChange(root, 'examples/artifact-format/changes/broker-recut/change.json');
    assert.ok(uncovered.readiness.issues.some((issue) => issue.code === 'SLICE_TEST_NOT_CHECKED' && issue.message.includes(testPath)));
  } finally {
    await cleanup(root);
  }
});

test('a protected path or feature test inside a slice or delta folder is refused', async () => {
  const CHANGE_DIRECTORY = 'examples/artifact-format/changes/broker-recut';
  const root = await fixtureProject();
  try {
    const slicePath = join(root, CHANGE_DIRECTORY, 'slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.protect = [`${CHANGE_DIRECTORY}/slices/s2/brief.md`];
    await writeFile(slicePath, JSON.stringify(slice));
    await assert.rejects(validateChange(root, `${CHANGE_DIRECTORY}/change.json`), { code: 'PROTECTED_PATH_IN_CHANGE_FOLDER' });
  } finally {
    await cleanup(root);
  }
  const deltaRoot = await fixtureProject();
  try {
    const delta = `${CHANGE_DIRECTORY}/deltas/contract.mjs`;
    await writeFile(join(deltaRoot, delta), 'contract\n');
    const changePath = join(deltaRoot, CHANGE_DIRECTORY, 'change.json');
    const change = JSON.parse(await readFile(changePath, 'utf8'));
    change.featureTests = [delta];
    change.integration = change.integration.map((item) => ({ ...item, testPaths: [delta] }));
    await writeFile(changePath, JSON.stringify(change));
    await assert.rejects(validateChange(deltaRoot, `${CHANGE_DIRECTORY}/change.json`), { code: 'PROTECTED_PATH_IN_CHANGE_FOLDER' });
  } finally {
    await cleanup(deltaRoot);
  }
});

const CHANGE_DIRECTORY = 'examples/artifact-format/changes/broker-recut';

// A registered task of this change, as the controller state file holds it.
async function registerState(root, tasks) {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(root, '.tinysdd', 'runs'), { recursive: true });
  await writeFile(join(root, '.tinysdd', 'runs', 'controller.json'), JSON.stringify({ schemaVersion: 1, tasks }));
}

// Sets one input of slice s1 to a path, copying the bytes of the file it replaces.
async function moveSliceInput(root, kind, target) {
  const slicePath = join(root, CHANGE_DIRECTORY, 'slices/s1/slice.json');
  const slice = JSON.parse(await readFile(slicePath, 'utf8'));
  const source = join(root, slice[kind]);
  await mkdir(dirname(join(root, target)), { recursive: true });
  await writeFile(join(root, target), await readFile(source));
  slice[kind] = target;
  await writeFile(slicePath, JSON.stringify(slice));
}

test('a new slice input inside another slice folder or deltas/ is refused', async () => {
  for (const kind of ['brief', 'context', 'checks']) {
    for (const target of [`${CHANGE_DIRECTORY}/slices/s2/${kind}-copy`, `${CHANGE_DIRECTORY}/deltas/${kind}-copy`]) {
      const root = await fixtureProject();
      try {
        await moveSliceInput(root, kind, target);
        await assert.rejects(validateChange(root, `${CHANGE_DIRECTORY}/change.json`), { code: 'SLICE_INPUT_IN_OTHER_FOLDER' }, `${kind} ${target}`);
      } finally {
        await cleanup(root);
      }
    }
  }
});

test('a new slice input outside every slice folder and deltas/ is allowed', async () => {
  for (const kind of ['brief', 'context', 'checks']) {
    for (const target of [`${CHANGE_DIRECTORY}/${kind}-copy`, `${CHANGE_DIRECTORY}/slices/${kind}-copy`, `examples/artifact-format/${kind}-copy`]) {
      const root = await fixtureProject();
      try {
        await moveSliceInput(root, kind, target);
        const result = await validateChange(root, `${CHANGE_DIRECTORY}/change.json`);
        assert.equal(result.warnings.some((item) => item.code === 'SLICE_INPUT_IN_OTHER_FOLDER'), false, `${kind} ${target}`);
      } finally {
        await cleanup(root);
      }
    }
  }
});

test('a registered slice whose input sits in another slice folder keeps it, with a warning', async () => {
  const root = await fixtureProject();
  try {
    await moveSliceInput(root, 'context', `${CHANGE_DIRECTORY}/slices/s2/context-copy`);
    await registerState(root, { 'broker-s1': { id: 'broker-s1', feature: 'broker-recut' } });
    const result = await validateChange(root, `${CHANGE_DIRECTORY}/change.json`);
    const warning = result.warnings.find((item) => item.code === 'SLICE_INPUT_IN_OTHER_FOLDER');
    assert.ok(warning, 'the registered slice gets a warning');
    assert.match(warning.message, /slice broker-s1 context is in another slice's folder or in deltas\//u);
  } finally {
    await cleanup(root);
  }
});

test('a registered task keeps its protected path in a change folder as a warning; a new one is still refused', async () => {
  const root = await fixtureProject();
  try {
    const contract = `${CHANGE_DIRECTORY}/slices/s1/contract.mjs`;
    await writeFile(join(root, contract), 'contract\n');
    const slicePath = join(root, CHANGE_DIRECTORY, 'slices/s1/slice.json');
    const slice = JSON.parse(await readFile(slicePath, 'utf8'));
    slice.protect = [contract];
    await writeFile(slicePath, JSON.stringify(slice));
    await registerState(root, { 'broker-s1': { id: 'broker-s1', feature: 'broker-recut', protect: [contract] } });
    const result = await validateChange(root, `${CHANGE_DIRECTORY}/change.json`);
    const warning = result.warnings.find((item) => item.code === 'PROTECTED_PATH_IN_CHANGE_FOLDER');
    assert.ok(warning, 'the registered protect entry gets a warning');
    assert.match(warning.message, /Move it out of slices\/ or deltas\//u);

    // The same path named by a slice that is not registered, or by another slice, is new.
    await registerState(root, { 'broker-s2': { id: 'broker-s2', feature: 'broker-recut', protect: [contract] } });
    await assert.rejects(validateChange(root, `${CHANGE_DIRECTORY}/change.json`), { code: 'PROTECTED_PATH_IN_CHANGE_FOLDER' });
  } finally {
    await cleanup(root);
  }
});
