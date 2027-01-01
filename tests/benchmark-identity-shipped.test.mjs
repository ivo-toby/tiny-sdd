import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectBenchmarkIdentity } from '../src/benchmark-runner.mjs';
import { benchmarkWorker, resolveConfig } from '../src/config.mjs';

// Config digests of the two shipped profiles, as origin/main computes them (#299: benchmarks keep the pinned limits).
// A change here means the benchmark identity of a shipped profile changed, which needs an operator decision.
const PINNED = {
  'titan-muse-glimmer-2x64k-lim-v1': 'c4c8244c1a9b898474f81e6f94018b9d4630101f2f23173c682f15d62dcadbb4',
  'titan-qwen38-q4s-2x128k-v1': '1587d2f32b52d1d2df48f652a029c6d1b6166fe370eee72ed5422fb73680e5f6',
};
const ROUTES = {
  'titan-muse-glimmer-2x64k-lim-v1': 'titan/llamacpp/muse-glimmer-2x64k',
  'titan-qwen38-q4s-2x128k-v1': 'titan/llamacpp/qwen3.8-q4s-2x128k',
};
const SUITE = fileURLToPath(new URL('../bench/implement-slice-suite', import.meta.url));

test('the shipped profiles keep their benchmark identity digests', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'tinysdd-identity-'));
  try {
    const agentDir = join(scratch, 'agent');
    await mkdir(agentDir, { recursive: true });
    const models = Object.entries(ROUTES).map(([, route]) => ({
      id: route, reasoning: true, maxTokens: 16384, contextWindow: 64000, compat: { thinkingFormat: 'qwen-chat-template' },
    }));
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { p: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:9/v1', models } } }));
    for (const [profile, route] of Object.entries(ROUTES)) {
      const project = join(scratch, profile);
      await mkdir(join(project, '.tinysdd'), { recursive: true });
      await writeFile(join(project, '.tinysdd/config.json'), JSON.stringify({
        schemaVersion: 1, defaultWorker: 'w', workers: { w: { type: 'pi', provider: 'p', model: route, profile } },
      }));
      const resolved = await resolveConfig(project, {});
      const identity = await inspectBenchmarkIdentity({
        projectRoot: project,
        suiteRoot: SUITE,
        suitePath: 'suite.json',
        worker: benchmarkWorker(resolved),
        profile: resolved.profile,
        model: resolved.worker.modelMetadata,
        maxCheckRuns: benchmarkWorker(resolved).limits.maxCheckRuns,
        runtime: { sandbox: 'bubblewrap', sourceAgentDir: agentDir, sourceEnv: {} },
        codeRevision: 'x',
        tinySddVersion: '0',
      });
      assert.equal(identity.configDigest, PINNED[profile], `${profile} benchmark config digest`);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
