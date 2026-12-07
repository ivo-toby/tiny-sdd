import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import { join } from 'node:path';
import { isRecord } from '../result.js';
import { makeProjectDir } from '../projects/fixtures.js';
import { writeRun } from '../review/engine-fixtures.js';
import type { ReviewEngine } from '../review/engine.js';
import type { FeatureEngine } from '../features/engine.js';
import { createProjectHub, type HubOptions, type ProjectHub } from '../projects/hub.js';
import { registryPath, writeFileAtomic } from '../projects/registry.js';
import type { SettingsService } from '../settings/service.js';
import { closeServer, createServer, listen, type ServerOptions } from '../server.js';
import { makeTempDir, TEST_ACCESS_KEY } from '../testing.js';
import { createStub, FIXTURE_PROJECT, type Stub } from '../tinysdd/stub-binary.js';

export interface ProjectSpec {
  readonly name: string;
  /** False leaves the git repository without `.tinysdd`. Default true. */
  readonly initialised?: boolean;
  /** Also writes the run folder the recorded launch names, so a page that reads its changes finds it. Default false. */
  readonly withRun?: boolean;
}

export interface HarnessOptions {
  readonly projects?: readonly ProjectSpec[];
  readonly server?: Partial<ServerOptions>;
  readonly hub?: Partial<HubOptions>;
  /** Absolute path of a `next` fixture; default is the recorded one. */
  readonly next?: string;
  /** Builds the review loop from the harness's hub, data directory and stub; started with the harness, closed with it. */
  /** More recorded CLI answers by command, for example `{ 'config show': 'config-show.json' }`. */
  readonly replay?: Readonly<Record<string, string>>;
  /** Builds the settings service from the harness's hub and data directory. */
  readonly settings?: (context: { readonly hub: ProjectHub; readonly dataDir: string; readonly root: string }) => SettingsService;
  readonly review?: (context: { readonly hub: ProjectHub; readonly dataDir: string; readonly stub: Stub; readonly root: string }) => ReviewEngine;
  /** Builds the document loop from the harness's hub and data directory; started with the harness, closed with it. */
  readonly features?: (context: { readonly hub: ProjectHub; readonly dataDir: string; readonly root: string }) => FeatureEngine;
}

export interface Harness {
  readonly root: string;
  readonly port: number;
  readonly key: string;
  readonly stub: Stub;
  readonly dataDir: string;
  readonly hub: ProjectHub;
  readonly announced: string[];
  readonly errors: string[];
  projectPath(name: string): string;
  close(): Promise<void>;
}

export interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly text: string;
}

export interface SendOptions {
  readonly method?: string;
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

type Port = Pick<Harness, 'port'>;

const RECORDED_RUN = 'worker-2026-12-01T10-00-05-000Z-abcd1234';

/** A project folder: a git work tree, with the recorded `.tinysdd` copied in unless opted out. */
export function makeApiProject(root: string, name: string, initialised = true, withRun = false): string {
  const path = makeProjectDir(root, name, { initialised });
  if (initialised) {
    cpSync(FIXTURE_PROJECT, join(path, '.tinysdd'), { recursive: true });
  }
  if (initialised && withRun) {
    // The recorded launch names a run; its folder exists, as it does after a real worker run.
    writeRun(path, RECORDED_RUN, 'alpha');
  }
  return path;
}

export function writeRegistry(dataDir: string, paths: Readonly<Record<string, string>>): void {
  mkdirSync(dataDir, { recursive: true });
  const projects = Object.entries(paths).map(([id, path]) => ({ id, path, name: id, addedAt: '2026-12-01T00:00:00.000Z' }));
  writeFileAtomic(registryPath(dataDir), JSON.stringify({ schemaVersion: 1, projects }));
}

async function startHub(root: string, stub: Stub, options: HarnessOptions, announced: string[]): Promise<{ hub: ProjectHub; dataDir: string; paths: Record<string, string> }> {
  const paths: Record<string, string> = {};
  for (const spec of options.projects ?? [{ name: 'alpha' }]) {
    paths[spec.name] = makeApiProject(root, spec.name, spec.initialised ?? true, spec.withRun ?? false);
  }
  const dataDir = join(root, 'data');
  writeRegistry(dataDir, paths);
  const hub = await createProjectHub({
    dataDir,
    binaryPath: stub.path,
    announce: (line) => announced.push(line),
    debounceMs: 20,
    registryRescanMs: 200,
    revalidateMs: 200,
    watcher: { debounceMs: 20, rescanMs: 200 },
    ...options.hub,
  });
  return { hub, dataDir, paths };
}

interface Loops {
  readonly review: ReviewEngine | undefined;
  readonly features: FeatureEngine | undefined;
  readonly settings: SettingsService | undefined;
}

/** The loops and services a test asked for, built from the harness's hub; the review loop and the document loop are started. */
function buildLoops(options: HarnessOptions, context: { readonly hub: ProjectHub; readonly dataDir: string; readonly stub: Stub; readonly root: string }): Loops {
  const review = options.review?.(context);
  review?.start();
  const features = options.features?.(context);
  features?.start();
  return { review, features, settings: options.settings?.(context) };
}

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const root = makeTempDir();
  const stub = createStub(join(root, 'stub'));
  stub.set({ replay: { 'config validate': 'config-validate.json', ...options.replay, ...(options.next === undefined ? {} : { next: options.next }) } });
  const announced: string[] = [];
  const errors: string[] = [];
  const { hub, dataDir, paths } = await startHub(root, stub, options, announced);
  const { review, features, settings } = buildLoops(options, { hub, dataDir, stub, root });
  const server: Server = createServer({
    version: '0.0.0-test',
    tinysdd: { version: '0.0.0-test', path: stub.path },
    host: '127.0.0.1',
    allowedHosts: [],
    trustProxy: false,
    accessKey: TEST_ACCESS_KEY,
    hub,
    dataDir,
    projectRoots: [root],
    staticRoot: join(root, 'web'),
    onError: (line) => errors.push(line),
    ...(review === undefined ? {} : { review }),
    ...(features === undefined ? {} : { features }),
    ...(settings === undefined ? {} : { settings }),
    ...options.server,
  });
  const listening = await listen(server, '127.0.0.1', 0);
  if (!listening.ok) {
    throw new Error(listening.error.message);
  }
  return {
    root,
    port: listening.value.port,
    key: TEST_ACCESS_KEY,
    stub,
    dataDir,
    hub,
    announced,
    errors,
    projectPath: (name) => paths[name] ?? '',
    async close() {
      await review?.close();
      await features?.close();
      await closeServer(server);
      await hub.close();
    },
  };
}

export function send(harness: Port, options: SendOptions): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const call = request(
      { host: '127.0.0.1', port: harness.port, method: options.method ?? 'GET', path: options.path, headers: options.headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    call.on('error', reject);
    call.end(options.body);
  });
}

export function json(reply: Reply): unknown {
  return JSON.parse(reply.text);
}

export function errorCode(reply: Reply): unknown {
  const body = json(reply);
  const error = isRecord(body) ? body['error'] : undefined;
  return isRecord(error) ? error['code'] : undefined;
}

export function bearer(key: string = TEST_ACCESS_KEY): Record<string, string> {
  return { authorization: `Bearer ${key}` };
}

export function sameOrigin(harness: Port): Record<string, string> {
  return { origin: `http://127.0.0.1:${String(harness.port)}`, 'content-type': 'application/json' };
}

export function postLogin(harness: Port, key: string): Promise<Reply> {
  return send(harness, { method: 'POST', path: '/api/login', headers: sameOrigin(harness), body: JSON.stringify({ key }) });
}

/** Logs in with the key and returns the `Cookie` header value for later calls. */
export async function login(harness: Port, key: string = TEST_ACCESS_KEY): Promise<string> {
  const reply = await postLogin(harness, key);
  const cookie = [reply.headers['set-cookie']].flat()[0]?.split(';')[0];
  if (reply.status !== HTTP_OK || cookie === undefined) {
    throw new Error(`login failed with ${String(reply.status)}: ${reply.text}`);
  }
  return cookie;
}

const EVENTUALLY_MS = 8000;
const POLL_MS = 20;
const HTTP_OK = 200;

export async function eventually(check: () => boolean | Promise<boolean>, timeoutMs = EVENTUALLY_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

export interface EventStream {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  text(): string;
  ended(): boolean;
  close(): void;
}

export function openStream(harness: Port, path: string, headers: Record<string, string>): Promise<EventStream> {
  return new Promise((resolve, reject) => {
    const call = request({ host: '127.0.0.1', port: harness.port, path, headers }, (response) => {
      let text = '';
      let ended = false;
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
      });
      response.on('close', () => {
        ended = true;
      });
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        text: () => text,
        ended: () => ended,
        close: () => {
          call.destroy();
        },
      });
    });
    call.on('error', reject);
    call.end();
  });
}

/** Writes a different controller.json so the watcher reports `tasks-changed`. */
export function touchTasks(project: string, counter: number): void {
  writeFileSync(join(project, '.tinysdd', 'runs', 'controller.json'), JSON.stringify({ touched: counter, pad: 'x'.repeat(counter) }));
}
