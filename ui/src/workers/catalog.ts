// The profile catalog: the profiles the CLI already sees plus the repository's profile files.
// Remote profiles are shown, never written, until the operator selects one or creates a new profile.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProfileCatalogData, ProfileCatalogEntry, ProfileCreateRequest, ProfileCreatedData } from '../api/settings-contract.js';
import { describeError, fail, isRecord, ok, type Result } from '../result.js';
import type { TinysddClient } from '../tinysdd/client.js';
import { stateOfStatus } from '../tinysdd/parse-worker.js';

export const PROFILE_CATALOG_URL = 'https://api.github.com/repos/ivo-toby/tiny-sdd/contents/profiles?ref=main';

const CACHE_MS = 300_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PROFILES = 100;
const MAX_REMOTE_BYTES = 262_144;
const PROFILE_ID = /^[a-z0-9][a-z0-9._-]*$/u;
const FETCH_HEADERS = { accept: 'application/vnd.github+json', 'user-agent': 'tiny-sdd-ui' };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type Client = Pick<TinysddClient, 'profileCatalog' | 'profilesNew' | 'profilesImport'>;

export interface ProfileCatalogOptions {
  readonly client: Client;
  /** Default `PROFILE_CATALOG_URL`; null leaves the catalog local only, as the test harness does. */
  readonly remoteUrl?: string | null;
  readonly fetchImpl?: FetchLike;
  readonly now?: () => number;
}

export interface ProfileCatalogService {
  /** Local profiles first, then repository profiles whose id is not already local. */
  list(projectPath: string): Promise<Result<ProfileCatalogData>>;
  create(projectPath: string, request: ProfileCreateRequest): Promise<Result<ProfileCreatedData>>;
  /** Fetches and installs a repository profile the CLI cannot see yet; false when it is not in the repository. */
  ensureLocal(projectPath: string, id: string): Promise<Result<boolean>>;
}

interface RemoteEntry {
  readonly entry: ProfileCatalogEntry;
  readonly raw: string;
}

interface RemoteCatalog {
  readonly reachable: boolean;
  readonly message: string | null;
  readonly entries: readonly RemoteEntry[];
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function booleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function remoteEntryOf(raw: unknown): ProfileCatalogEntry | undefined {
  if (!isRecord(raw) || typeof raw['id'] !== 'string' || !PROFILE_ID.test(raw['id'])) {
    return undefined;
  }
  const status = stringOrNull(raw['status']);
  const model = isRecord(raw['model']) ? raw['model'] : {};
  const runtime = isRecord(raw['runtime']) ? raw['runtime'] : {};
  const budget = isRecord(raw['responseBudget']) ? raw['responseBudget'] : {};
  const limits = isRecord(raw['limits']) ? raw['limits'] : {};
  return {
    id: raw['id'],
    status,
    state: stateOfStatus(status),
    route: stringOrNull(model['route']),
    location: 'github',
    source: 'github',
    conflict: false,
    contextWindow: numberOrNull(model['contextWindow']),
    parallel: numberOrNull(model['parallel']),
    maxTokens: numberOrNull(budget['maxTokens']),
    timeoutMs: numberOrNull(limits['timeoutMs']),
    thinking: stringOrNull(runtime['thinking']),
    reasoning: booleanOrNull(runtime['reasoning']),
  };
}

async function fetchText(fetchImpl: FetchLike, url: string): Promise<Result<string>> {
  try {
    const response = await fetchImpl(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
      return fail('PROFILE_CATALOG_FAILED', `GitHub answered HTTP ${String(response.status)}.`);
    }
    const text = await response.text();
    return text.length > MAX_REMOTE_BYTES ? fail('PROFILE_CATALOG_FAILED', 'the profile file is too large.') : ok(text);
  } catch (error) {
    return fail('PROFILE_CATALOG_FAILED', describeError(error));
  }
}

async function remoteFileOf(fetchImpl: FetchLike, item: Readonly<Record<string, unknown>>): Promise<RemoteEntry | undefined> {
  const url = stringOrNull(item['download_url']);
  const name = stringOrNull(item['name']);
  if (url === null) {
    return undefined;
  }
  if (name?.endsWith('.json') !== true) {
    return undefined;
  }
  const text = await fetchText(fetchImpl, url);
  if (!text.ok) {
    return undefined;
  }
  try {
    const raw: unknown = JSON.parse(text.value);
    const entry = remoteEntryOf(raw);
    return entry === undefined ? undefined : { entry, raw: text.value };
  } catch {
    return undefined;
  }
}

async function fetchRemoteList(fetchImpl: FetchLike, url: string): Promise<RemoteCatalog> {
  const listed = await fetchText(fetchImpl, url);
  if (!listed.ok) {
    return { reachable: false, message: `The profile catalog on GitHub could not be read: ${listed.error.message}`, entries: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(listed.value);
  } catch {
    return { reachable: false, message: 'The profile catalog on GitHub could not be read: it is not JSON.', entries: [] };
  }
  if (!Array.isArray(parsed)) {
    return { reachable: false, message: 'The profile catalog on GitHub could not be read: it is not a list of files.', entries: [] };
  }
  const files = parsed.filter((item): item is Readonly<Record<string, unknown>> => isRecord(item) && typeof item['name'] === 'string' && item['name'].endsWith('.json')).slice(0, MAX_PROFILES);
  const entries = (await Promise.all(files.map((item) => remoteFileOf(fetchImpl, item)))).filter((entry): entry is RemoteEntry => entry !== undefined);
  return { reachable: true, message: null, entries };
}

function mergeCatalog(local: readonly ProfileCatalogEntry[], remote: RemoteCatalog): ProfileCatalogData {
  const known = new Set(local.map((profile) => profile.id));
  return {
    profiles: [...local, ...remote.entries.map((entry) => entry.entry).filter((entry) => !known.has(entry.id))],
    remote: { reachable: remote.reachable, message: remote.message },
  };
}

// A tiny adapter keeps the cache and the temp-file import out of the route handlers.
function remoteReader(remoteUrl: string | null, fetchImpl: FetchLike, now: () => number): { read: () => Promise<RemoteCatalog>; clear: () => void } {
  let cache: { readonly at: number; readonly result: RemoteCatalog } | undefined;
  return {
    async read() {
      if (remoteUrl === null) {
        return { reachable: false, message: null, entries: [] };
      }
      if (cache !== undefined && now() - cache.at < CACHE_MS) {
        return cache.result;
      }
      const result = await fetchRemoteList(fetchImpl, remoteUrl);
      cache = { at: now(), result };
      return result;
    },
    clear() {
      cache = undefined;
    },
  };
}

async function installRemote(client: Client, projectPath: string, found: RemoteEntry): Promise<Result<boolean>> {
  const dir = await mkdtemp(join(tmpdir(), 'tinysdd-profile-'));
  try {
    const file = join(dir, `${found.entry.id}.json`);
    await writeFile(file, found.raw);
    const imported = await client.profilesImport(projectPath, file);
    if (!imported.ok) {
      return imported.error.cli?.code === 'PROFILE_EXISTS' ? ok(true) : imported;
    }
    return ok(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function localList(client: Client, projectPath: string): Promise<Result<readonly ProfileCatalogEntry[]>> {
  const listed = await client.profileCatalog(projectPath);
  return listed.ok ? ok(listed.value.profiles) : listed;
}

export function createProfileCatalog(options: ProfileCatalogOptions): ProfileCatalogService {
  const remoteUrl = options.remoteUrl === undefined ? PROFILE_CATALOG_URL : options.remoteUrl;
  const remote = remoteReader(remoteUrl, options.fetchImpl ?? globalThis.fetch, options.now ?? (() => Date.now()));
  const list = async (projectPath: string): Promise<Result<ProfileCatalogData>> => {
    const localProfiles = await localList(options.client, projectPath);
    return localProfiles.ok ? ok(mergeCatalog(localProfiles.value, await remote.read())) : localProfiles;
  };
  return {
    list,
    async create(projectPath, request) {
      const created = await options.client.profilesNew(projectPath, request);
      if (!created.ok) {
        return created;
      }
      const catalog = await list(projectPath);
      return catalog.ok ? ok({ id: created.value.id, path: created.value.path, catalog: catalog.value }) : catalog;
    },
    async ensureLocal(projectPath, id) {
      const localProfiles = await localList(options.client, projectPath);
      if (!localProfiles.ok) {
        return localProfiles;
      }
      if (localProfiles.value.some((profile) => profile.id === id)) {
        return ok(true);
      }
      if (remoteUrl === null) {
        return ok(false);
      }
      const found = (await remote.read()).entries.find((entry) => entry.entry.id === id);
      if (found === undefined) {
        return ok(false);
      }
      const installed = await installRemote(options.client, projectPath, found);
      if (installed.ok) {
        remote.clear();
      }
      return installed;
    },
  };
}
