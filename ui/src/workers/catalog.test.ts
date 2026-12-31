import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import type { ProfileCatalogEntry, ProfileCreateRequest } from '../api/settings-contract.js';
import { fail, ok, type Result } from '../result.js';
import { createProfileCatalog } from './catalog.js';

const LOCAL: ProfileCatalogEntry = {
  id: 'qwen-v1', status: 'baseline', state: 'measured', route: 'titan/qwen', location: 'bundled', source: 'bundled', conflict: false,
  contextWindow: 128_000, parallel: 1, maxTokens: 16_384, timeoutMs: 600_000, thinking: 'medium', reasoning: true,
};

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

function profileJson(id: string, route: string): Record<string, unknown> {
  return { schemaVersion: 1, id, status: 'proposed', model: { route, contextWindow: 64_000, parallel: 2 }, runtime: { thinking: 'low', reasoning: true }, responseBudget: { maxTokens: 32768 }, limits: { timeoutMs: 600_000 }, instructions: '', evidence: [], limitations: ['test'] };
}

function fakeFetch(pages: Readonly<Record<string, unknown>>): (input: string) => Promise<Response> {
  return (input) => {
    const body = pages[input];
    return Promise.resolve(body === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 }));
  };
}

type ProfileClient = Pick<Parameters<typeof createProfileCatalog>[0]['client'], 'profileCatalog' | 'profilesNew' | 'profilesImport'>;

function client(overrides: Partial<ProfileClient> = {}): { readonly importedFiles: { file: string; body: string }[]; readonly value: ProfileClient } {
  const importedFiles: { file: string; body: string }[] = [];
  const value: ProfileClient = {
    profileCatalog: () => Promise.resolve(ok({ profiles: [LOCAL], warnings: [] })),
    profilesNew: () => Promise.resolve(ok({ id: 'new-v1', path: '/tmp/new-v1.json' })),
    profilesImport: async (_project, file) => {
      importedFiles.push({ file, body: await readFile(file, 'utf8') });
      return ok({ id: 'remote-v1', path: '/tmp/remote-v1.json' });
    },
    ...overrides,
  };
  return { importedFiles, value };
}

describe('the profile catalog', () => {
  it('keeps the local profiles and adds repository profiles the CLI does not know', async () => {
    const remote = profileJson('remote-v1', 'titan/deepseek');
    const fetchImpl = fakeFetch({
      'https://catalog.test/profiles': [{ name: 'remote-v1.json', download_url: 'https://catalog.test/remote-v1.json' }, { name: 'readme.md', download_url: 'https://catalog.test/readme.md' }],
      'https://catalog.test/remote-v1.json': remote,
    });
    const catalog = createProfileCatalog({ client: client().value, remoteUrl: 'https://catalog.test/profiles', fetchImpl });
    const listed = valueOf(await catalog.list('/project'));
    assert.deepEqual(listed.profiles.map((entry) => [entry.id, entry.source]), [['qwen-v1', 'bundled'], ['remote-v1', 'github']]);
    const entry = listed.profiles.find((item) => item.id === 'remote-v1');
    if (entry === undefined) {
      throw new Error('remote profile missing');
    }
    assert.deepEqual([entry.state, entry.maxTokens, entry.thinking], ['proposed', 32_768, 'low']);
    assert.equal(listed.remote.reachable, true);
  });

  it('keeps the local list usable and says why when GitHub cannot be read', async () => {
    const fetchImpl = fakeFetch({});
    const catalog = createProfileCatalog({ client: client().value, remoteUrl: 'https://catalog.test/profiles', fetchImpl });
    const listed = valueOf(await catalog.list('/project'));
    assert.deepEqual(listed.profiles.map((entry) => entry.id), ['qwen-v1']);
    assert.equal(listed.remote.reachable, false);
    assert.match(listed.remote.message ?? '', /could not be read: GitHub answered HTTP 404/u);
  });

  it('installs a repository profile only when a worker selects it, through the CLI import', async () => {
    const fake = client();
    const fetchImpl = fakeFetch({
      'https://catalog.test/profiles': [{ name: 'remote-v1.json', download_url: 'https://catalog.test/remote-v1.json' }],
      'https://catalog.test/remote-v1.json': profileJson('remote-v1', 'titan/deepseek'),
    });
    const catalog = createProfileCatalog({ client: fake.value, remoteUrl: 'https://catalog.test/profiles', fetchImpl });
    const installed = await catalog.ensureLocal('/project', 'remote-v1');
    assert.deepEqual(installed, ok(true));
    assert.equal(fake.importedFiles.length, 1);
    assert.match(fake.importedFiles[0]?.body ?? '', /"id":"remote-v1"/u);
    assert.deepEqual(await catalog.ensureLocal('/project', 'not-in-the-repository'), ok(false));
    assert.deepEqual(await catalog.ensureLocal('/project', 'qwen-v1'), ok(true));
    assert.equal(fake.importedFiles.length, 1, 'a known local profile is not fetched or imported again');
  });

  it('creates a local profile with the CLI and returns the refreshed catalog', async () => {
    let createdWith: ProfileCreateRequest | undefined;
    const fake = client({
      profilesNew: (_project, request) => {
        createdWith = request;
        return Promise.resolve(ok({ id: 'new-v1', path: '/tmp/new-v1.json' }));
      },
    });
    const catalog = createProfileCatalog({ client: fake.value, remoteUrl: null });
    const request: ProfileCreateRequest = { route: 'titan/deepseek', maxTokens: 32_768, thinking: 'low', reasoning: true };
    const created = valueOf(await catalog.create('/project', request));
    assert.equal(created.id, 'new-v1');
    assert.equal(created.catalog.remote.reachable, false);
    assert.deepEqual(createdWith, request);
  });

  it('surfaces a CLI refusal without writing anything', async () => {
    const fake = client({ profilesNew: () => Promise.resolve(fail('INVALID_BODY', 'bad route')) });
    const catalog = createProfileCatalog({ client: fake.value, remoteUrl: null });
    const created = await catalog.create('/project', { route: 'bad route' });
    assert.equal(created.ok, false);
    assert.equal(created.error.code, 'INVALID_BODY');
  });
});
