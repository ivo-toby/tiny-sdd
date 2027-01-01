import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectBenchmarkIdentity } from '../src/benchmark-runner.mjs';
import { benchmarkWorker, resolveConfig } from '../src/config.mjs';

// The worker part of the benchmark identity of two shipped profiles, as main computed it before #299: benchmarks keep
// their limits. The whole config digest also holds the Node, Pi and sandbox of the machine, so it cannot be pinned.
// A change here means the benchmark identity of a shipped profile changed, which needs an operator decision.
const PINNED = {
  'titan-muse-glimmer-2x64k-lim-v1': {
    profileDigest: '680fb1062f48c4910ef4b143fcf4ed05b02b74d1e89772510a54871093025764',
    limits: { timeoutMs: 1_200_000, maxToolCalls: 100, firstWriteMs: null },
  },
  'titan-qwen38-q4s-2x128k-v1': {
    profileDigest: 'ce03ed1e9111ca7a1b1f76de5a158eb9584ac75a3ca8ef848bc5f6bd3af8657a',
    limits: { timeoutMs: 600_000, maxToolCalls: 100, firstWriteMs: null },
  },
};
const SETTINGS = {
  sandbox: 'bubblewrap',
  effectiveMaxTokens: 16384,
  effectiveReasoning: true,
  effectiveThinkingControl: 'sent',
  effectiveThinkingReason: 'thinkingFormat qwen-chat-template sends an enable value',
  effectiveThinkingField: 'UNKNOWN',
  effectiveThinkingBudgetValue: 'UNKNOWN',
  effectiveCompat: { thinkingFormat: 'qwen-chat-template' },
  endpointFingerprint: 'http://127.0.0.1:9/v1',
};
const ROUTES = {
  'titan-muse-glimmer-2x64k-lim-v1': 'titan/llamacpp/muse-glimmer-2x64k',
  'titan-qwen38-q4s-2x128k-v1': 'titan/llamacpp/qwen3.8-q4s-2x128k',
};
const SUITE = fileURLToPath(new URL('../bench/implement-slice-suite', import.meta.url));

test('the shipped profiles keep their benchmark identity', async () => {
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
      assert.deepEqual(identity.identity.worker, { ...PINNED[profile], settings: SETTINGS }, `${profile} benchmark identity`);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
