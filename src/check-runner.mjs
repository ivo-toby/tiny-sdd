// Host-side runner for one declared check (docs/worker-runtime-next.md 3.1).
//
// The code a check runs is model-written plus project dependencies, so it runs
// in its own sandbox: bubblewrap on Linux, Seatbelt (sandbox-exec) on macOS.
// Either way there is no network, no inherited environment, a scratch copy of
// the candidate and resource limits where the platform has them. It never runs
// as root: a Linux root caller drops to an unprivileged uid with setpriv first
// (the kernel does not apply RLIMIT_NPROC to root), without setpriv the runner
// refuses to run, and on macOS a root caller is refused because Seatbelt has no
// privilege drop. Nothing here is verification or acceptance evidence.
import { accessSync, constants as fsConstants, createWriteStream, statSync } from 'node:fs';
import { lchown, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { TinySDDError, containedSymlinkTarget, isPlainObject, normalizeProjectRelative, tinyError } from './fs-utils.mjs';
import { buildSeatbeltCheckProfile } from './macos-sandbox.mjs';
import { GIT_ENV, resolveCheckGit } from './check-tools.mjs';

const MIB = 1024 * 1024;

export const CHECK_LIMIT_DEFAULTS = Object.freeze({
  // Node 24's V8 reserves more than 24 GiB of virtual address space for WebAssembly guard regions (vitest hits this).
  addressSpaceBytes: 32 * 1024 * MIB,
  // Extra tasks (processes and threads) the check may create, on top of what its
  // uid already runs: RLIMIT_NPROC counts every task of the uid on the host.
  maxProcesses: 512,
  fileSizeBytes: 256 * MIB,
  // The candidate must fit, and /work inside the sandbox is a tmpfs of this
  // size. Like /tmp and /dev/shm it is RAM-backed, and RLIMIT_AS does not cover
  // it, so up to scratchBytes + 2 * tmpfsBytes (+ tmpfsBytes and 16 MiB for
  // the links of a dependency mount) of memory can be used per check.
  scratchBytes: 512 * MIB,
  tmpfsBytes: 256 * MIB,
  storedOutputBytes: MIB,
  returnedTailBytes: 16 * 1024,
});

const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 600000;
const KILL_GRACE_MS = 2000;
const PROBE_TIMEOUT_MS = 10000;
const HEAD_BYTES = 1024;
const BWRAP_DEFAULTS = ['/usr/bin/bwrap', '/bin/bwrap'];
const PRLIMIT_DEFAULTS = ['/usr/bin/prlimit'];
const SETPRIV_DEFAULTS = ['/usr/bin/setpriv', '/bin/setpriv'];
const SANDBOX_EXEC_DEFAULTS = ['/usr/bin/sandbox-exec'];
const OPTION_KEYS = ['candidateDir', 'check', 'dependencyMounts', 'nodeRoot', 'limits', 'runAs', 'bwrapPath', 'prlimitPath', 'setprivPath', 'sandboxExecPath', 'tempRoot', 'signal', 'docker', 'loopback', 'gitPath'];
// Tool caches that live in node_modules (Vite's bundled config, Vitest's
// results, generic caches). In a mount they become empty writable scratch.
export const MOUNT_CACHE_DIRECTORIES = Object.freeze(['.cache', '.vite', '.vite-temp']);
// Seatbelt cannot allow name resolution for localhost alone, so on macOS a
// loopback check resolves it in Node: dns.lookup answers localhost from this
// table and passes every other name through, where the sandbox refuses it.
export const LOCALHOST_LOOKUP = `'use strict';
const dns = require('node:dns');
const { syncBuiltinESMExports } = require('node:module');
const ADDRESSES = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
const local = (name) => typeof name === 'string' && name.toLowerCase().replace(/\\.$/, '') === 'localhost';
function answer(options) {
  const value = typeof options === 'number' ? { family: options } : (options ?? {});
  const family = value.family === 'IPv4' ? 4 : value.family === 'IPv6' ? 6 : value.family;
  return { all: value.all === true, list: family === 4 || family === 6 ? ADDRESSES.filter((item) => item.family === family) : ADDRESSES };
}
const lookup = dns.lookup;
dns.lookup = function (hostname, options, callback) {
  if (!local(hostname)) return lookup.apply(this, arguments);
  if (typeof options === 'function') { callback = options; options = {}; }
  const { all, list } = answer(options);
  process.nextTick(() => (all ? callback(null, list) : callback(null, list[0].address, list[0].family)));
  return {};
};
const promised = dns.promises.lookup;
dns.promises.lookup = async function (hostname, options) {
  if (!local(hostname)) return promised.apply(this, arguments);
  const { all, list } = answer(options);
  return all ? list : list[0];
};
syncBuiltinESMExports();
`;
// Docker access is for feature acceptance only (src/feature-integration.mjs);
// the worker's run_checks channel never passes it. Inside bubblewrap the
// declared socket is bound here. Ryuk mounts the daemon-side socket path,
// which is not the sandbox path, so it is passed separately.
const BWRAP_DOCKER_SOCKET = '/run/tinysdd/docker.sock';
// The sandbox gets its own fixed hosts file: test runners resolve localhost
// (vitest does at startup), and nothing about the host's names is exposed.
const SANDBOX_HOSTS = '127.0.0.1 localhost\n::1 localhost\n';
export const DOCKER_DAEMON_SOCKET_DEFAULT = '/var/run/docker.sock';
const DOCKER_ENV = Object.freeze(['DOCKER_HOST', 'TESTCONTAINERS_HOST_OVERRIDE', 'TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE']);
// nobody and nogroup: the uid a root caller drops to unless runAs says otherwise.
const DEFAULT_DROP_ID = 65534;
const MAX_ID = 4294967294;
// bwrap adds PWD itself when --chdir is used and it cannot be unset.
const SANDBOX_ENV = Object.freeze(['PATH', 'HOME', 'CI', 'LANG', 'PWD']);
// The candidate is bound read-only at /input and copied into the /work tmpfs
// here, so what the check writes is bounded by the tmpfs size. The script is
// fixed text: the check's argv reaches the shell only as "$@", never as script.
// cp -a keeps the modes (the exec bit) and works for an unprivileged uid; its
// own errors are folded into the one setup message.
// There is no cd: bwrap --chdir /work already set the directory, and a cd would
// add OLDPWD to the check's environment.
const SETUP_PREFIX = 'tinysdd-setup: ';
const SETUP_FAILURE_EXIT = 125;
const COPY_AND_EXEC = `err=$(cp -a /input/. /work/ 2>&1) || { printf '${SETUP_PREFIX}copying the candidate into the sandbox failed: %s\\n' "$err" >&2; exit ${SETUP_FAILURE_EXIT}; }; exec "$@"`;
// Linux dependency mounts (#280). The mount is bound read-only once, under
// MOUNT_ROOT/<index>/<target> (so a package's real path still has a
// node_modules above it), and /work/<target> becomes a real directory in the
// /work tmpfs holding one link per top-level entry, as on macOS
// (linkMountEntries): the tool caches are empty directories, a top-level link
// keeps its text so a workspace link resolves into the work copy, and an @scope
// directory is expanded one level. The links are made inside the sandbox by this
// fixed prelude (node, with buffer names, so any byte in a name works; no
// bwrap argument per entry, no host-side listing to go stale). Because a
// package whose real path is below the bind follows the mount's own links,
// MOUNT_ROOT/<index> also gets a link to each sibling of the target in the
// work copy: ../../packages/core from the bind lands on /work/packages/core.
const MOUNT_ROOT = '/mnt/tinysdd';
// The links of /work/<target> live in the same /work tmpfs as the candidate,
// which may use all of scratchBytes. A link longer than ~128 bytes costs a page,
// so a mount gets this much more room (4,096 such links; the candidate budget
// itself is unchanged, and the check can use at most this much extra).
const MOUNT_LINK_HEADROOM_BYTES = 16 * 1024 * 1024;
const MOUNT_PRELUDE = [
  'const fs = require("node:fs");',
  `const caches = ${JSON.stringify(MOUNT_CACHE_DIRECTORIES)}.map((name) => Buffer.from(name));`,
  'const buf = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value));',
  'const join = (dir, name) => Buffer.concat([buf(dir), Buffer.from("/"), buf(name)]);',
  'function link(source, target, top) {',
  '  for (const name of fs.readdirSync(source, { encoding: "buffer" })) {',
  '    const from = join(source, name);',
  '    const to = join(target, name);',
  '    const info = fs.lstatSync(from);',
  '    if (top && caches.some((cache) => cache.equals(name))) fs.mkdirSync(to, { mode: 0o700 });',
  '    else if (info.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from, { encoding: "buffer" }), to);',
  '    else if (top && info.isDirectory() && name[0] === 0x40) { fs.mkdirSync(to, { mode: 0o700 }); link(from, to, false); }',
  '    else fs.symlinkSync(from, to);',
  '  }',
  '}',
  'try {',
  '  const count = Number(process.argv[1]);',
  '  const targets = process.argv.slice(2, 2 + count);',
  '  for (const target of targets) fs.mkdirSync("/work/" + target, { recursive: true, mode: 0o700 });',
  '  targets.forEach((target, index) => {',
  '    const segments = target.split("/");',
  `    const root = "${MOUNT_ROOT}/" + index;`,
  '    for (let depth = 0; depth < segments.length; depth += 1) {',
  '      const relative = segments.slice(0, depth).join("/");',
  '      const from = relative === "" ? "/work" : "/work/" + relative;',
  '      const into = relative === "" ? root : root + "/" + relative;',
  '      fs.mkdirSync(into, { recursive: true });',
  '      for (const name of fs.readdirSync(from, { encoding: "buffer" })) {',
  '        if (!name.equals(Buffer.from(segments[depth]))) fs.symlinkSync(join(from, name), join(into, name));',
  '      }',
  '    }',
  '  });',
  `  targets.forEach((target, index) => link("${MOUNT_ROOT}/" + index + "/" + target, "/work/" + target, true));`,
  '} catch (error) {',
  '  process.stderr.write(String(error.code ?? "") + " " + String(error.syscall ?? "") + " " + String(error.message).slice(0, 200));',
  '  process.exit(1);',
  '}',
].join(' ');
const COPY_MOUNT_AND_EXEC = `err=$(cp -a /input/. /work/ 2>&1) || { printf '${SETUP_PREFIX}copying the candidate into the sandbox failed: %s\\n' "$err" >&2; exit ${SETUP_FAILURE_EXIT}; }; count=$1; shift; err=$(/opt/node/bin/node -e '${MOUNT_PRELUDE}' -- "$count" "$@" 2>&1) || { printf '${SETUP_PREFIX}preparing the dependency mounts failed: %s\\n' "$err" >&2; exit ${SETUP_FAILURE_EXIT}; }; shift "$count"; exec "$@"`;
// bwrap 0.8 and later can stop the check from creating nested user namespaces.
// It is probed once per bwrap, and an older or unwilling bwrap just runs without it.
const USERNS_PROBE_ARGS = ['--unshare-all', '--unshare-user', '--disable-userns', '--cap-drop', 'ALL', '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64', '--', '/bin/true'];
const usernsProbes = new Map();

function invalid(message, details = undefined) {
  return tinyError('CHECK_INVALID', message, details);
}

function unavailable(message, details = undefined) {
  return tinyError('CHECK_RUNNER_UNAVAILABLE', message, details);
}

function findExecutable(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !isAbsolute(candidate)) continue;
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Keep looking through the bounded list; there is no PATH lookup.
    }
  }
  return null;
}

// A caller with root's identity or privileges drops to an unprivileged uid
// before the sandbox; an unprivileged caller cannot switch users and runs as itself.
function isPrivileged() {
  return process.getuid() === 0 || process.geteuid() === 0;
}

// Checked before anything reads the caller's identity: process.getuid and its
// siblings do not exist on Windows.
function unsupportedPlatform(platform = process.platform) {
  if (platform === 'linux' || platform === 'darwin') return null;
  return `the check runner requires Linux or macOS (this is ${platform})`;
}

function locateBinaries({ platform = process.platform, bwrapPath, prlimitPath, setprivPath, sandboxExecPath, privileged } = {}) {
  const unsupported = unsupportedPlatform(platform);
  if (unsupported) return { reason: unsupported };
  const asRoot = privileged ?? isPrivileged();
  if (platform === 'darwin') {
    // Seatbelt has no privilege drop: a root caller would be refused per run,
    // so availability refuses it up front and never advertises run_checks.
    if (asRoot) return { reason: 'the check runner will not run checks as root: Seatbelt has no privilege drop, so run the worker as an unprivileged user' };
    const candidates = sandboxExecPath === undefined ? SANDBOX_EXEC_DEFAULTS : [sandboxExecPath];
    const sandboxExec = findExecutable(candidates);
    if (!sandboxExec) return { reason: `sandbox-exec is not an executable file (tried ${candidates.join(', ')})` };
    return { kind: 'seatbelt', sandboxExec };
  }
  const bwrapCandidates = bwrapPath === undefined ? BWRAP_DEFAULTS : [bwrapPath];
  const bwrap = findExecutable(bwrapCandidates);
  if (!bwrap) return { reason: `bubblewrap is not an executable file (tried ${bwrapCandidates.join(', ')})` };
  const prlimitCandidates = prlimitPath === undefined ? PRLIMIT_DEFAULTS : [prlimitPath];
  const prlimit = findExecutable(prlimitCandidates);
  if (!prlimit) return { reason: `prlimit is not an executable file (tried ${prlimitCandidates.join(', ')})` };
  if (!asRoot) return { kind: 'linux-bubblewrap', bwrap, prlimit, setpriv: null };
  const setprivCandidates = setprivPath === undefined ? SETPRIV_DEFAULTS : [setprivPath];
  const setpriv = findExecutable(setprivCandidates);
  if (!setpriv) {
    return { reason: `the check runner will not run checks as root without dropping to an unprivileged user, and setpriv is unavailable (tried ${setprivCandidates.join(', ')})` };
  }
  return { kind: 'linux-bubblewrap', bwrap, prlimit, setpriv };
}

export function checkRunnerAvailable(options = {}) {
  const found = locateBinaries(options);
  return found.reason ? { available: false, reason: found.reason } : { available: true, reason: null, runner: found.kind };
}

function projectRelative(input, field) {
  let normalized;
  try {
    normalized = normalizeProjectRelative(input, field);
  } catch (error) {
    throw invalid(error.message, { field });
  }
  if (normalized !== input) throw invalid(`${field} must be a normalized project-relative path`, { field });
  return normalized;
}

function parseLimits(overrides) {
  const limits = { ...CHECK_LIMIT_DEFAULTS };
  if (overrides === undefined) return limits;
  if (!isPlainObject(overrides)) throw invalid('limits must be an object');
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(CHECK_LIMIT_DEFAULTS, key)) throw invalid(`limits contains unknown key: ${key}`);
    if (!Number.isSafeInteger(value) || value < 1) throw invalid(`limits.${key} must be a positive integer`);
    limits[key] = value;
  }
  return limits;
}

function parseMounts(dependencyMounts) {
  if (dependencyMounts === undefined) return [];
  if (!Array.isArray(dependencyMounts)) throw invalid('dependencyMounts must be an array');
  const mounts = dependencyMounts.map((mount, index) => {
    const label = `dependencyMounts[${index}]`;
    if (!isPlainObject(mount)) throw invalid(`${label} must be an object`);
    for (const key of Object.keys(mount)) {
      if (key !== 'source' && key !== 'target') throw invalid(`${label} contains unknown key: ${key}`);
    }
    if (typeof mount.source !== 'string') throw invalid(`${label}.source must be an absolute path`);
    return { source: mount.source, target: projectRelative(mount.target, `${label}.target`) };
  });
  for (const [index, mount] of mounts.entries()) {
    for (const other of mounts.slice(index + 1)) {
      if (mount.target === other.target) throw invalid(`dependency mount target is declared twice: ${mount.target}`);
      if (mount.target.startsWith(`${other.target}/`) || other.target.startsWith(`${mount.target}/`)) {
        throw invalid(`dependency mount targets must not nest: ${mount.target}, ${other.target}`);
      }
    }
  }
  return mounts;
}

function socketPath(value, label) {
  if (typeof value !== 'string' || !isAbsolute(value) || resolve(value) !== value || /[\x00-\x1f\x7f]/u.test(value) || Buffer.byteLength(value) > 1024) {
    throw invalid(`${label} must be a normalized absolute path without control characters`);
  }
  return value;
}

function parseDocker(docker) {
  if (docker === undefined) return null;
  if (!isPlainObject(docker)) throw invalid('docker must be an object with a socket path');
  for (const key of Object.keys(docker)) {
    if (key !== 'socket' && key !== 'daemonSocket') throw invalid(`docker contains unknown key: ${key}`);
  }
  return {
    socket: socketPath(docker.socket, 'docker.socket'),
    daemonSocket: docker.daemonSocket === undefined ? DOCKER_DAEMON_SOCKET_DEFAULT : socketPath(docker.daemonSocket, 'docker.daemonSocket'),
  };
}

// The declared socket must exist and be a unix socket now. Seatbelt matches
// resolved paths, so the declared path, the link's own canonical location
// (/var/run -> /private/var/run) and its final target are all granted.
async function resolveDockerSocket(docker) {
  const missing = (message) => tinyError('CHECK_DOCKER_SOCKET', message, { socket: docker.socket });
  let canonical;
  let linkLocation;
  try {
    await lstat(docker.socket);
    canonical = await realpath(docker.socket);
    linkLocation = join(await realpath(dirname(docker.socket)), basename(docker.socket));
  } catch (error) {
    throw missing(`declared docker socket does not exist or cannot be resolved: ${docker.socket} (${error?.code ?? 'unreadable'})`);
  }
  if (!(await stat(canonical)).isSocket()) throw missing(`declared docker socket is not a unix socket: ${docker.socket}`);
  return { ...docker, resolvedSocket: canonical, sockets: [...new Set([docker.socket, linkLocation, canonical])] };
}

function parseRunAs(runAs) {
  if (runAs !== undefined) {
    if (!isPlainObject(runAs)) throw invalid('runAs must be an object with uid and gid');
    for (const key of Object.keys(runAs)) {
      if (key !== 'uid' && key !== 'gid') throw invalid(`runAs contains unknown key: ${key}`);
    }
    for (const key of ['uid', 'gid']) {
      if (!Number.isSafeInteger(runAs[key]) || runAs[key] < 1 || runAs[key] > MAX_ID) {
        throw invalid(`runAs.${key} must be an integer from 1 to ${MAX_ID}: a check never runs as root`);
      }
    }
  }
  // Seatbelt has no setpriv equivalent, so a macOS caller always runs as
  // itself; a root caller is refused later, when locateBinaries runs.
  if (process.platform !== 'darwin' && isPrivileged()) return { uid: runAs?.uid ?? DEFAULT_DROP_ID, gid: runAs?.gid ?? DEFAULT_DROP_ID, drop: true };
  const own = { uid: process.getuid(), gid: process.getgid() };
  if (runAs !== undefined && (runAs.uid !== own.uid || runAs.gid !== own.gid)) {
    throw invalid(`runAs must be absent or the current uid and gid (${own.uid}:${own.gid}); an unprivileged process cannot switch users`);
  }
  return { ...own, drop: false };
}

function parseCheck(check, mounts) {
  if (!isPlainObject(check)) throw invalid('check must be an object');
  const { id, argv, timeoutMs } = check;
  if (typeof id !== 'string' || id.length === 0 || id.includes('\0')) throw invalid('check.id must be a nonempty string');
  if (!Array.isArray(argv) || argv.length === 0) throw invalid('check.argv must be a nonempty array of strings');
  argv.forEach((arg, index) => {
    if (typeof arg !== 'string' || arg.length === 0 || arg.includes('\0')) {
      throw invalid(`check.argv[${index}] must be a nonempty string without NUL`);
    }
  });
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw invalid(`check.timeoutMs must be an integer from ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}`);
  }
  return { id, argv: [...argv], timeoutMs, executable: sandboxExecutable(argv[0], mounts) };
}

function sandboxExecutable(argv0, mounts) {
  if (argv0 === 'node') return '/opt/node/bin/node';
  const path = projectRelative(argv0, 'check.argv[0]');
  if (!mounts.some((mount) => path.startsWith(`${mount.target}/`))) {
    throw invalid('check.argv[0] must be node or a path inside a declared dependency mount', { field: 'check.argv[0]' });
  }
  return `/work/${path}`;
}

function parseRequest(options) {
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.includes(key)) throw invalid(`runCheck options contain unknown key: ${key}`);
  }
  for (const key of ['bwrapPath', 'prlimitPath', 'setprivPath', 'sandboxExecPath', 'tempRoot', 'nodeRoot']) {
    if (options[key] !== undefined && typeof options[key] !== 'string') throw invalid(`${key} must be a string`);
  }
  if (typeof options.candidateDir !== 'string') throw invalid('candidateDir must be an absolute path');
  if (options.signal !== undefined && !(options.signal instanceof AbortSignal)) throw invalid('signal must be an AbortSignal');
  if (options.gitPath !== undefined && options.gitPath !== null && (typeof options.gitPath !== 'string' || !isAbsolute(options.gitPath))) throw invalid('gitPath must be an absolute path or null');
  const mounts = parseMounts(options.dependencyMounts);
  return {
    candidateDir: options.candidateDir,
    check: parseCheck(options.check, mounts),
    mounts,
    nodeRoot: options.nodeRoot ?? dirname(dirname(process.execPath)),
    limits: parseLimits(options.limits),
    runAs: parseRunAs(options.runAs),
    docker: parseDocker(options.docker),
    loopback: parseLoopback(options.loopback),
  };
}

function parseLoopback(value) {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw invalid('loopback must be a boolean');
  return value;
}

// Paths are compared with their realpath so a symlinked parent cannot point a
// mount or the copy somewhere the caller did not name.
async function assertRealDirectory(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
    throw invalid(`${label} must be an absolute path`);
  }
  let info;
  let canonical;
  try {
    info = await lstat(path);
    canonical = await realpath(path);
  } catch {
    throw invalid(`${label} is not a readable directory: ${path}`);
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw invalid(`${label} must be a real directory: ${path}`);
  if (canonical !== path) throw invalid(`${label} resolves through a symlink: ${path}`);
}

async function resolveTempRoot(requested) {
  const chosen = requested ?? [process.env.TINYSDD_TMPDIR, process.env.TMPDIR].find((value) => typeof value === 'string' && value.length > 0) ?? '/tmp';
  let canonical;
  try {
    canonical = await realpath(chosen);
    if (!(await lstat(canonical)).isDirectory()) throw new Error('not a directory');
  } catch {
    throw invalid(`temporary directory is not usable: ${chosen}`);
  }
  return canonical;
}

// tmpfs charges whole pages, so a candidate only fits the /work tmpfs if its
// files are counted that way.
function pageFootprint(bytes) {
  return Math.ceil(bytes / 4096) * 4096;
}

function checkPreparation(signal, deadline) {
  if (signal?.aborted) throw tinyError('CHECK_CANCELLED', 'check cancelled before execution');
  if (deadline !== undefined && Date.now() >= deadline) throw tinyError('CHECK_DEADLINE', 'check deadline expired before execution');
}

async function copyRegularFile(from, to, info, budget, label, signal, deadline) {
  checkPreparation(signal, deadline);
  let input;
  try {
    // O_NOFOLLOW and O_NONBLOCK close the window between lstat and open in
    // which an entry could become a symlink or a FIFO.
    input = await open(from, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  } catch (error) {
    throw invalid(`candidateDir file cannot be copied: ${label} (${error.code ?? 'unreadable'})`);
  }
  try {
    const opened = await input.stat();
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) {
      throw invalid(`candidateDir changed while it was being copied: ${label}`);
    }
    const refuse = () => invalid(`candidateDir exceeds the scratch limit of ${budget.limit} bytes`, { limit: budget.limit });
    if (budget.used + pageFootprint(opened.size) > budget.limit) throw refuse();
    let copied = 0;
    await pipeline(
      input.createReadStream(),
      async function* countBytes(source) {
        for await (const chunk of source) {
          checkPreparation(signal, deadline);
          copied += chunk.length;
          if (budget.used + pageFootprint(copied) > budget.limit) throw refuse();
          yield chunk;
        }
      },
      // Owner read is forced: after a root caller's chown the dropped uid reads it as owner.
      createWriteStream(to, { flags: 'wx', mode: (opened.mode & 0o777) | 0o400 }),
    );
    budget.used += pageFootprint(copied);
  } finally {
    await input.close().catch(() => {});
  }
}

async function copyDirectory(from, to, budget, prefix = '', signal, deadline) {
  checkPreparation(signal, deadline);
  for (const entry of await readdir(from, { withFileTypes: true })) {
    checkPreparation(signal, deadline);
    const label = `${prefix}${entry.name}`;
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    const info = await lstat(source);
    if (info.isDirectory()) {
      // Owner rwx is forced so the copy can be filled and later removed.
      await mkdir(target, { mode: (info.mode & 0o777) | 0o700 });
      await copyDirectory(source, target, budget, `${label}/`, signal, deadline);
    } else if (info.isFile()) {
      await copyRegularFile(source, target, info, budget, label, signal, deadline);
    } else if (info.isSymbolicLink()) {
      // A relative link that stays inside the candidate (AGENTS.md -> CLAUDE.md)
      // is recreated as the same link; it cannot reach anything outside /work.
      const linkTarget = await readlink(source);
      if (containedSymlinkTarget(label, linkTarget) === null) {
        throw invalid(`candidateDir contains a symlink that leaves the candidate: ${label}`, { path: label });
      }
      await symlink(linkTarget, target);
    } else {
      throw invalid(`candidateDir contains a special file; only regular files, directories and contained symlinks are copied: ${label}`, { path: label });
    }
  }
}

// The sandbox runs as the target uid, which has to read the host copy. The
// scratch directory stays 0700, so nobody else can.
async function giveToUser(path, uid, gid, signal, deadline) {
  checkPreparation(signal, deadline);
  await lchown(path, uid, gid);
  if (!(await lstat(path)).isDirectory()) return;
  for (const entry of await readdir(path)) await giveToUser(join(path, entry), uid, gid, signal, deadline);
}

function copyFailure(error) {
  if (error instanceof TinySDDError) return error;
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return tinyError('CHECK_CANCELLED', 'check cancelled before execution');
  if (error?.code === 'CHECK_DEADLINE') return tinyError('CHECK_DEADLINE', 'check deadline expired before execution');
  if (error?.code === 'ENOSPC' || error?.code === 'EDQUOT') return unavailable(`scratch space ran out while copying candidateDir (${error.code})`);
  return invalid(`candidateDir could not be copied: ${error?.code ?? error?.message}`);
}

// A dependency mount is read-only, so the candidate cannot also have something
// at the target: copying into it would fail inside the sandbox, and a file or
// directory there would otherwise be hidden by the mount.
async function assertMountPointsFree(input, mounts, signal, deadline) {
  for (const { target } of mounts) {
    checkPreparation(signal, deadline);
    const segments = target.split('/');
    let current = input;
    for (const [index, segment] of segments.entries()) {
      checkPreparation(signal, deadline);
      current = join(current, segment);
      let info;
      try {
        info = await lstat(current);
      } catch (error) {
        if (error?.code === 'ENOENT') break;
        throw error;
      }
      if (index === segments.length - 1) throw invalid(`dependency mount target already exists in candidateDir: ${target}`, { target });
      if (!info.isDirectory()) throw invalid(`dependency mount target is below a file in candidateDir: ${target}`, { target });
    }
  }
}

// Runs a short host probe (ps, sysctl) with an empty environment. The kill
// timer is cleared when it exits so it never signals a reused process group.
async function captureProbeOutput(command, args, signal, deadline) {
  checkPreparation(signal, deadline);
  const name = command.split('/').pop();
  const stdout = await new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: {}, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const kill = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(kill, PROBE_TIMEOUT_MS);
    signal?.addEventListener('abort', kill, { once: true });
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', (error) => reject(unavailable(`${name} could not be started: ${error.message}`)));
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', kill);
      try {
        checkPreparation(signal, deadline);
      } catch (error) {
        reject(error);
        return;
      }
      if (code === 0) resolve(out);
      else reject(unavailable(`${name} exited ${code}`));
    });
  });
  return stdout;
}

// Darwin has no /proc. XNU's RLIMIT_NPROC counts processes per uid (fork1
// compares chgproccnt(uid)), not threads, so the baseline counts the uid's
// process lines, unlike the Linux /proc scan which counts threads.
async function countDarwinUserProcesses(uid, signal, deadline) {
  const stdout = await captureProbeOutput('/bin/ps', ['-A', '-o', 'uid='], signal, deadline);
  let processes = 0;
  for (const line of stdout.split('\n')) {
    checkPreparation(signal, deadline);
    if (/^\s*\d+\s*$/u.test(line) && Number(line.trim()) === uid) processes += 1;
  }
  return processes;
}

// kern.maxprocperuid caps RLIMIT_NPROC for a non-root caller; XNU either
// quietly lowers the value to the cap or the ulimit call fails, so the runner
// refuses to claim maxProcesses above it. Returns null when the sysctl cannot
// be read, in which case the wrapper's own ulimit failure is the backstop.
async function darwinMaxProcPerUid(signal, deadline) {
  let stdout;
  try {
    stdout = await captureProbeOutput('/usr/sbin/sysctl', ['-n', 'kern.maxprocperuid'], signal, deadline);
  } catch (error) {
    // Cancellation and the setup deadline still stop the run.
    if (error.code === 'CHECK_CANCELLED' || error.code === 'CHECK_DEADLINE') throw error;
    return null;
  }
  const value = Number(stdout.trim());
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

// RLIMIT_NPROC counts every task of the real uid on the host, threads
// included, not only the sandbox's. A fixed limit would stop a busy account
// from starting the sandbox at all, so the limit is this baseline plus the
// extra tasks the check may create. The uid counted is the one the check runs
// as, which is not the caller's when a root caller drops privileges.
async function countUserTasks(uid, signal, deadline) {
  checkPreparation(signal, deadline);
  let entries;
  try {
    entries = await readdir('/proc');
  } catch (error) {
    throw unavailable(`cannot count the uid's tasks to set the process limit: ${error.code ?? error.message}`);
  }
  let tasks = 0;
  for (const entry of entries) {
    checkPreparation(signal, deadline);
    if (!/^\d+$/u.test(entry)) continue;
    let status;
    try {
      status = await readFile(`/proc/${entry}/status`, 'utf8');
    } catch {
      continue; // The process exited during the scan.
    }
    if (Number(/^Uid:\t(\d+)/mu.exec(status)?.[1]) === uid) tasks += Number(/^Threads:\t(\d+)/mu.exec(status)?.[1] ?? 1);
  }
  return tasks;
}

// The setpriv drop that comes before everything else when the caller is root.
// An unprivileged bwrap behaves differently from a privileged one, so the
// probe below goes through the same drop as the real run.
function launcher(binaries, runAs) {
  if (!runAs.drop) return { command: null, prefix: [] };
  return {
    command: binaries.setpriv,
    prefix: [`--reuid=${runAs.uid}`, `--regid=${runAs.gid}`, '--clear-groups', '--no-new-privs', '--'],
  };
}

function killProbe(child) {
  if (!child?.pid) return;
  try { process.kill(-child.pid, 'SIGKILL'); }
  catch { try { child.kill('SIGKILL'); } catch { /* already exited */ } }
}

function runNamespaceProbe(command, args, { signal, deadline } = {}) {
  const cancellable = signal !== undefined || deadline !== undefined;
  return new Promise((resolve, reject) => {
    let child;
    let timer;
    let stopError;
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      callback();
    };
    const stop = (error = undefined) => {
      if (settled || stopError !== undefined) return;
      stopError = error;
      killProbe(child);
    };
    const abort = () => stop(tinyError('CHECK_CANCELLED', 'check cancelled before execution'));
    const complete = (callback) => finish(() => {
      if (stopError !== undefined) reject(stopError);
      else callback();
    });
    try {
      checkPreparation(signal, deadline);
      // Keep the probe in its own process group so cancellation cannot leave
      // a bwrap/setpriv child running after the check has returned.
      child = spawn(command, args, { env: {}, detached: true, stdio: 'ignore' });
    } catch (error) {
      if (error instanceof TinySDDError) {
        reject(error);
        return;
      }
      resolve('allowed');
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    child.on('error', () => complete(() => resolve('allowed')));
    child.on('close', (code) => complete(() => resolve(code === 0 ? 'disabled' : 'allowed')));
    const timeoutMs = deadline === undefined ? 10000 : Math.max(1, Math.min(10000, deadline - Date.now()));
    timer = setTimeout(() => {
      stop(cancellable ? tinyError('CHECK_DEADLINE', 'check deadline expired before execution') : undefined);
    }, timeoutMs);
  });
}

function nestedUserNamespaces(binaries, runAs, signal, deadline) {
  const key = [binaries.setpriv, binaries.bwrap, runAs.drop ? `${runAs.uid}:${runAs.gid}` : 'self'].join('\0');
  const { command, prefix } = launcher(binaries, runAs);
  const args = [...prefix, ...(command ? [binaries.bwrap] : []), ...USERNS_PROBE_ARGS];
  if (usernsProbes.has(key)) return Promise.resolve(usernsProbes.get(key));
  return runNamespaceProbe(command ?? binaries.bwrap, args, { signal, deadline }).then((value) => {
    usernsProbes.set(key, value);
    return value;
  });
}

// Darwin has no bind mounts, so each mount target in the work copy is a real
// directory of links to the mount's top-level entries (#209). Node resolves a
// package's real path and looks for node_modules above it, which works because
// the source keeps its own name; the top level itself stays writable scratch
// for caches such as node_modules/.vite-temp, never the mount. A link at the
// top level (a workspace link, @scope/pkg -> ../../packages/pkg) is recreated
// with the same text, so it resolves into the work copy as it does on Linux.
async function linkMountEntries(source, target, label, top) {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    const path = `${label}/${entry.name}`;
    const info = await lstat(from);
    if (info.isSymbolicLink()) {
      const linkTarget = await readlink(from);
      if (containedSymlinkTarget(path, linkTarget) === null) throw invalid(`dependency mount symlink leaves the project: ${path}`, { path });
      await symlink(linkTarget, to);
    } else if (top && MOUNT_CACHE_DIRECTORIES.includes(entry.name)) {
      // Even when the project already has one, the check gets its own.
      await mkdir(to, { mode: 0o700 });
    } else if (top && info.isDirectory() && entry.name.startsWith('@')) {
      await mkdir(to, { mode: 0o700 });
      await linkMountEntries(from, to, path, false);
    } else {
      await symlink(from, to);
    }
  }
}

async function linkMountPoints(work, mounts) {
  for (const mount of mounts) {
    const target = join(work, mount.target);
    await mkdir(target, { recursive: true, mode: 0o700 });
    await linkMountEntries(mount.source, target, mount.target, true);
  }
}

// Seatbelt argument vector: the profile is written next to the scratch copy and
// sandbox-exec execs the check's argv directly. The scrubbed environment goes
// through spawn's env (sandbox-exec keeps it), so no env(1) is launched inside
// the sandbox. There is no network rule to allow: (deny default) already denies
// all outbound traffic.
function seatbeltArguments({ nodeExecutable, profilePath, work, check, wrapper }) {
  const executable = check.executable === '/opt/node/bin/node' ? nodeExecutable : join(work, check.executable.replace(/^\/work\//u, ''));
  // The argv reaches the shell only as "$@", never as script text.
  return ['-f', profilePath, '/bin/bash', '-c', wrapper, 'tinysdd-check', executable, ...check.argv.slice(1)];
}

function dockerEnvironment(docker, socket) {
  return {
    DOCKER_HOST: `unix://${socket}`,
    // Published container ports are reached on IPv4 loopback; an address
    // avoids a resolver lookup the sandbox does not allow.
    TESTCONTAINERS_HOST_OVERRIDE: '127.0.0.1',
    TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE: docker.daemonSocket,
  };
}

// git's own directory goes before /usr/bin, where git is the xcrun shim.
function seatbeltEnvironment({ nodeRoot, work, home, tmp, docker = null, localhostLookup = null, git = null }) {
  return Object.freeze({
    PATH: [join(nodeRoot, 'bin'), ...(git === null ? [] : [git.binDir]), '/usr/bin', '/bin'].join(':'),
    HOME: home,
    TMPDIR: tmp,
    CI: '1',
    LANG: 'C.UTF-8',
    PWD: work,
    ...(docker === null ? {} : dockerEnvironment(docker, docker.socket)),
    ...(localhostLookup === null ? {} : { NODE_OPTIONS: `--require "${localhostLookup}"` }),
    ...(git === null ? {} : GIT_ENV),
  });
}

function dockerRecord(docker, network) {
  return { network, docker: { socket: docker.socket, resolvedSocket: docker.resolvedSocket, daemonSocket: docker.daemonSocket } };
}

// Exported for argument tests. With docker, the check keeps the host network
// namespace: Docker publishes container ports on the host's loopback, which a
// private namespace cannot reach, and bubblewrap cannot narrow a shared
// namespace to loopback. The socket itself already lets the check start
// containers with any network access, so this is part of the same opt-in.
// `git` is already inside the /usr or /bin binds (src/check-tools.mjs); only
// its directory is added to PATH when it is not /usr/bin or /bin.
function linuxPath(git) {
  const extra = git === null || ['/usr/bin', '/bin'].includes(git.binDir) ? [] : [git.binDir];
  return ['/opt/node/bin', ...extra, '/usr/bin', '/bin'].join(':');
}

export function sandboxArguments({ binaries, nodeRoot, input, hosts, mounts, limits, check, processLimit, nestedUserns, docker = null, git = null }) {
  const tmpfsSize = String(limits.tmpfsBytes);
  const dockerArgs = docker === null ? [] : [
    '--share-net',
    '--bind', docker.resolvedSocket, BWRAP_DOCKER_SOCKET,
    // testcontainers reads os.userInfo() before it starts Ryuk; these name
    // only the uid the check runs as.
    ...(docker.passwd === undefined ? [] : ['--ro-bind', docker.passwd, '/etc/passwd', '--ro-bind', docker.group, '/etc/group']),
    ...Object.entries(dockerEnvironment(docker, BWRAP_DOCKER_SOCKET)).flatMap(([name, value]) => ['--setenv', name, value]),
  ];
  return [
    `--as=${limits.addressSpaceBytes}`,
    `--nproc=${processLimit}`,
    `--fsize=${limits.fileSizeBytes}`,
    '--',
    binaries.bwrap,
    '--clearenv',
    '--die-with-parent', '--unshare-all', '--new-session',
    ...(nestedUserns === 'disabled' ? ['--unshare-user', '--disable-userns'] : []),
    // The check never runs as root, so bwrap is unprivileged and already drops
    // its capabilities; stating it keeps that true if it were ever not.
    '--cap-drop', 'ALL',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--dir', '/opt', '--ro-bind', nodeRoot, '/opt/node',
    '--proc', '/proc', '--dev', '/dev',
    '--size', tmpfsSize, '--tmpfs', '/tmp',
    '--size', tmpfsSize, '--tmpfs', '/dev/shm',
    '--remount-ro', '/dev',
    ...(hosts === undefined ? [] : ['--ro-bind', hosts, '/etc/hosts']),
    '--ro-bind', input, '/input',
    '--size', String(limits.scratchBytes + (mounts.length === 0 ? 0 : MOUNT_LINK_HEADROOM_BYTES)), '--tmpfs', '/work',
    ...(mounts.length === 0 ? [] : ['--size', tmpfsSize, '--tmpfs', MOUNT_ROOT]),
    ...mounts.flatMap((mount, index) => ['--ro-bind', mount.source, `${MOUNT_ROOT}/${index}/${mount.target}`]),
    '--setenv', 'PATH', linuxPath(git), '--setenv', 'HOME', '/tmp', '--setenv', 'CI', '1', '--setenv', 'LANG', 'C.UTF-8',
    ...(git === null ? [] : Object.entries(GIT_ENV).flatMap(([name, value]) => ['--setenv', name, value])),
    ...dockerArgs,
    '--chdir', '/work',
    '--', '/bin/sh', '-c', mounts.length === 0 ? COPY_AND_EXEC : COPY_MOUNT_AND_EXEC,
    'tinysdd-check', ...(mounts.length === 0 ? [] : [String(mounts.length), ...mounts.map((mount) => mount.target)]), check.executable, ...check.argv.slice(1),
  ];
}

// Keeps the last `limit` bytes: a failing run ends with its summary.
class OutputCapture {
  constructor(limit) {
    this.limit = limit;
    this.chunks = [];
    this.stored = 0;
    this.total = 0;
    this.head = Buffer.alloc(0);
  }

  push(chunk) {
    this.total += chunk.length;
    if (this.head.length < HEAD_BYTES) this.head = Buffer.concat([this.head, chunk.subarray(0, HEAD_BYTES - this.head.length)]);
    this.chunks.push(chunk);
    this.stored += chunk.length;
    while (this.chunks.length > 1 && this.stored - this.chunks[0].length >= this.limit) this.stored -= this.chunks.shift().length;
  }

  finish() {
    const all = Buffer.concat(this.chunks);
    return all.length > this.limit ? keepLast(all, this.limit) : all;
  }
}

// Cutting inside a UTF-8 sequence would start the text with replacement
// characters, so the cut moves forward to the next character boundary.
function keepLast(buffer, bytes) {
  let start = buffer.length - bytes;
  const end = Math.min(buffer.length, start + 3);
  while (start < end && (buffer[start] & 0xc0) === 0x80) start += 1;
  return buffer.subarray(start);
}

function summarizeOutput(capture, limits) {
  const stored = capture.finish();
  const tailBytes = stored.length > limits.returnedTailBytes ? keepLast(stored, limits.returnedTailBytes) : stored;
  const omitted = capture.total - tailBytes.length;
  return {
    totalBytes: capture.total,
    storedBytes: stored.length,
    truncated: capture.total > stored.length,
    tailTruncated: tailBytes.length < stored.length,
    text: stored.toString('utf8'),
    tail: `${omitted > 0 ? `[... ${omitted} earlier bytes omitted ...]\n` : ''}${tailBytes.toString('utf8')}`,
  };
}

// groupWatchdog (Seatbelt) gives the check a watchdog pipe on fd 3 and kills its
// process group when it exits. The two go together: the watchdog holds fd 3 open,
// so the child's close event waits for that kill.
function runSandbox({ command, args, cwd, env, timeoutMs, capture, signal, groupWatchdog = false }) {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    let settled = false;
    let timedOut = false;
    let killTimer;
    let graceTimer;
    let child;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(graceTimer);
      signal?.removeEventListener('abort', abort);
      child?.stdio?.[3]?.destroy();
      callback();
    };
    const abort = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      graceTimer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, KILL_GRACE_MS);
    };
    if (signal?.aborted) { reject(invalid('check cancelled before execution')); return; }
    try {
      // env: {} so prlimit and bwrap inherit nothing from the host, and
      // detached so the whole group can be killed on timeout. The Seatbelt
      // backend passes its scrubbed values through env instead, because
      // sandbox-exec keeps its environment and launches the argv directly.
      // The watchdog pipe is fd 3, not stdin: Node's pipe is a socket, and bash
      // with a socket on stdin assumes rshd and reads the system bashrc.
      child = spawn(command, args, { env: env ?? {}, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe', ...(groupWatchdog ? ['pipe'] : [])] });
    } catch (error) {
      reject(unavailable(`could not start the check sandbox: ${error.message}`, { code: error.code }));
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.on('error', (error) => finish(() => reject(unavailable(`could not start the check sandbox: ${error.message}`, { code: error.code }))));
    // The child may exit without reading; its closed pipe is not a host error.
    child.stdio[3]?.on('error', () => {});
    child.stdout.on('data', (chunk) => capture.push(chunk));
    child.stderr.on('data', (chunk) => capture.push(chunk));
    // Without a PID namespace nothing takes background processes down with the
    // check, so its group is killed as soon as the check itself exits.
    if (groupWatchdog) {
      child.on('exit', () => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
        graceTimer ??= setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, KILL_GRACE_MS);
      });
    }
    child.on('close', (exitCode, signal) => finish(() => {
      resolve({ exitCode, signal, timedOut, durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1e6) });
    }));
    killTimer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      // The group kill (and on Linux the PID namespace) takes the sandbox
      // down. If something still holds the pipes open, stop waiting for them.
      graceTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_GRACE_MS);
    }, timeoutMs);
  });
}

// setpriv, prlimit and bwrap report their own failures as "setpriv: ...",
// "prlimit: ..." or "bwrap: ...", and the wrapper script reports a failed copy
// as "tinysdd-setup: ..." with exit 125. Any of them means the sandbox was never
// fully built and the check did not run. A check that cannot be executed is not
// one of these: the shell reports that as exit 127 and it stays a failing check.
function sandboxSetupFailure(run, head) {
  if (run.timedOut || run.exitCode === 0 || run.signal) return null;
  const text = head.toString('utf8');
  if (text.startsWith(SETUP_PREFIX)) return run.exitCode === SETUP_FAILURE_EXIT ? text : null;
  return ['bwrap: ', 'prlimit: ', 'setpriv: '].some((prefix) => text.startsWith(prefix)) ? text : null;
}

// The check only ever writes inside the sandbox, and the host copy is bound
// read-only, so a plain recursive remove is enough: the copy's directories are
// created owner-writable.
async function removeScratch(scratch) {
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}

export async function runCheck(options) {
  if (!isPlainObject(options)) throw invalid('runCheck options must be an object');
  const platform = unsupportedPlatform();
  if (platform) throw unavailable(platform);
  const request = parseRequest(options);
  const setupDeadline = options.signal === undefined ? undefined : Date.now() + request.check.timeoutMs;
  checkPreparation(options.signal, setupDeadline);
  // Availability may be asked about a hypothetical caller; a real run always uses this process's identity.
  const binaries = locateBinaries({ ...options, privileged: isPrivileged() });
  if (binaries.reason) throw unavailable(binaries.reason);
  const seatbelt = binaries.kind === 'seatbelt';

  await assertRealDirectory(request.candidateDir, 'candidateDir');
  for (const mount of request.mounts) {
    checkPreparation(options.signal, setupDeadline);
    await assertRealDirectory(mount.source, `dependency mount source for ${mount.target}`);
  }
  await assertRealDirectory(request.nodeRoot, 'nodeRoot');
  try {
    accessSync(join(request.nodeRoot, 'bin', 'node'), fsConstants.X_OK);
  } catch {
    throw invalid(`nodeRoot has no executable bin/node: ${request.nodeRoot}`);
  }
  const docker = request.docker === null ? null : await resolveDockerSocket(request.docker);
  const git = await resolveCheckGit({ platform: process.platform, gitPath: options.gitPath, signal: options.signal });
  const tempRoot = await resolveTempRoot(options.tempRoot);
  checkPreparation(options.signal, setupDeadline);
  if (tempRoot === request.candidateDir || tempRoot.startsWith(`${request.candidateDir}/`)) {
    throw invalid('tempRoot must not be inside candidateDir');
  }

  let scratch;
  try {
    scratch = await mkdtemp(join(tempRoot, 'tinysdd-check-'));
  } catch (error) {
    throw unavailable(`could not create a scratch directory in ${tempRoot}: ${error.code ?? error.message}`);
  }
  try {
    const input = join(scratch, 'input');
    await mkdir(input, { mode: 0o700 });
    await copyDirectory(request.candidateDir, input, { used: 0, limit: request.limits.scratchBytes }, '', options.signal, setupDeadline).catch((error) => {
      throw copyFailure(error);
    });
    await assertMountPointsFree(input, request.mounts, options.signal, setupDeadline);
    const hosts = join(scratch, 'hosts');
    if (!seatbelt) await writeFile(hosts, SANDBOX_HOSTS, { mode: 0o644 });
    const { runAs } = request;
    if (!seatbelt && docker !== null) {
      docker.passwd = join(scratch, 'passwd');
      docker.group = join(scratch, 'group');
      await writeFile(docker.passwd, `check:x:${runAs.uid}:${runAs.gid}:check:/tmp:/bin/sh\n`, { mode: 0o644 });
      await writeFile(docker.group, `check:x:${runAs.gid}:\n`, { mode: 0o644 });
    }

    if (runAs.drop) await giveToUser(scratch, runAs.uid, runAs.gid, options.signal, setupDeadline);

    if (seatbelt) {
      const work = join(scratch, 'work');
      const home = join(scratch, 'home');
      const tmp = join(scratch, 'tmp');
      // Nothing else reads the scratch copy on macOS, so it becomes /work as is.
      await rename(input, work);
      await mkdir(home, { mode: 0o700 });
      await mkdir(tmp, { mode: 0o700 });
      await linkMountPoints(work, request.mounts);
      const profilePath = join(scratch, 'check.sb');
      // A symlinked bin/node (Homebrew) is granted and started at its target.
      const nodeExecutable = await realpath(join(request.nodeRoot, 'bin', 'node'));
      const loopback = request.loopback || docker !== null;
      const profile = buildSeatbeltCheckProfile({ work, home, tmp, nodeExecutable, mounts: request.mounts, docker: docker === null ? null : { sockets: docker.sockets }, loopback, git });
      let localhostLookup = null;
      if (loopback) {
        localhostLookup = join(home, '.tinysdd-localhost.cjs');
        await writeFile(localhostLookup, LOCALHOST_LOOKUP, { mode: 0o600 });
      }
      await writeFile(profilePath, profile, { mode: 0o600 });
      // sandbox-exec runs its command with the process working directory, so
      // cwd makes the check start in the scratch work copy like --chdir /work.
      // RLIMIT_FSIZE and RLIMIT_NPROC both work on Darwin; like prlimit on
      // Linux they are set through a fixed bash wrapper, and the wrapper
      // refuses to run (exit 125, tinysdd-setup:) when either ulimit fails,
      // which sandboxSetupFailure turns into CHECK_RUNNER_UNAVAILABLE. NPROC
      // counts processes per uid on XNU, so the baseline counts processes and
      // is checked against kern.maxprocperuid, which caps the limit. RLIMIT_AS
      // has no Darwin equivalent that covers everything node maps, so
      // addressSpaceBytes stays unenforced.
      const processBaseline = await countDarwinUserProcesses(runAs.uid, options.signal, setupDeadline);
      const maxProcPerUid = await darwinMaxProcPerUid(options.signal, setupDeadline).catch(() => null);
      const processLimit = processBaseline + request.limits.maxProcesses;
      const processLimitApplied = maxProcPerUid === null || processLimit <= maxProcPerUid;
      // bash is used for the wrapper because Darwin's /bin/sh (and Linux dash)
      // have no ulimit -u; bash supports both -f and -u. A failing ulimit
      // aborts with the setup-failure convention instead of running unenforced.
      // macOS has no --die-with-parent either: before the limits apply, a
      // background reader waits on fd 3, a pipe the host never writes. When the
      // host exits or is killed the pipe closes and the reader kills the check's
      // process group. The check itself does not inherit fd 3.
      const wrapper = [
        '{ read -r _ <&3 || :; kill -9 0; } & exec 3<&-',
        `ulimit -f ${Math.floor(request.limits.fileSizeBytes / 512)} || { printf '${SETUP_PREFIX}setting the file-size limit failed\\n' >&2; exit ${SETUP_FAILURE_EXIT}; }`,
        `ulimit -u ${processLimit} || { printf '${SETUP_PREFIX}setting the process limit failed\\n' >&2; exit ${SETUP_FAILURE_EXIT}; }`,
        'exec "$@"',
      ].join('; ');
      const env = seatbeltEnvironment({ nodeRoot: request.nodeRoot, work, home, tmp, docker, localhostLookup, git });
      checkPreparation(options.signal, setupDeadline);
      const capture = new OutputCapture(request.limits.storedOutputBytes);
      const remainingTimeout = setupDeadline === undefined ? request.check.timeoutMs : setupDeadline - Date.now();
      const run = await runSandbox({
        command: binaries.sandboxExec,
        args: seatbeltArguments({ nodeExecutable, profilePath, work, check: request.check, wrapper }),
        cwd: work,
        env,
        timeoutMs: remainingTimeout,
        capture,
        signal: options.signal,
        groupWatchdog: true,
      });
      const setupFailure = sandboxSetupFailure(run, capture.head);
      if (setupFailure) throw unavailable('the check sandbox could not be created; the check did not run', { output: setupFailure });
      return {
        id: request.check.id,
        argv: request.check.argv,
        exitCode: run.exitCode,
        signal: run.signal,
        timedOut: run.timedOut,
        durationMs: run.durationMs,
        output: summarizeOutput(capture, request.limits),
        limits: request.limits,
        sandbox: {
          runner: 'seatbelt',
          sandboxExec: binaries.sandboxExec,
          network: loopback ? 'loopback' : 'none',
          env: Object.keys(env),
          ...(docker === null ? {} : dockerRecord(docker, 'loopback')),
          runAs: { uid: runAs.uid, gid: runAs.gid },
          tools: { git: git?.executable ?? null },
          profile: 'check.sb',
          limitsApplied: ['fileSizeBytes', ...(processLimitApplied ? ['maxProcesses'] : []), 'storedOutputBytes', 'returnedTailBytes'],
          limitsNotApplied: ['addressSpaceBytes', 'tmpfsBytes', 'scratchBytes', ...(processLimitApplied ? [] : ['maxProcesses'])],
          processBaseline,
          ...(maxProcPerUid === null ? {} : { maxProcPerUid }),
        },
      };
    }

    // Measured right before the spawn, so the baseline is as current as it can be.
    const processBaseline = await countUserTasks(runAs.uid, options.signal, setupDeadline);
    const nestedUserns = await nestedUserNamespaces(binaries, runAs, options.signal, setupDeadline);
    checkPreparation(options.signal, setupDeadline);
    const capture = new OutputCapture(request.limits.storedOutputBytes);
    const { command: dropCommand, prefix: dropPrefix } = launcher(binaries, runAs);
    const sandboxArgs = sandboxArguments({
      binaries,
      nodeRoot: request.nodeRoot,
      input,
      hosts,
      mounts: request.mounts,
      limits: request.limits,
      check: request.check,
      processLimit: processBaseline + request.limits.maxProcesses,
      nestedUserns,
      docker,
      git,
    });
    const remainingTimeout = setupDeadline === undefined ? request.check.timeoutMs : setupDeadline - Date.now();
    checkPreparation(options.signal, setupDeadline);
    const run = await runSandbox({
      command: dropCommand ?? binaries.prlimit,
      args: dropCommand ? [...dropPrefix, binaries.prlimit, ...sandboxArgs] : sandboxArgs,
      timeoutMs: remainingTimeout,
      capture,
      signal: options.signal,
    });
    const setupFailure = sandboxSetupFailure(run, capture.head);
    if (setupFailure) throw unavailable('the check sandbox could not be created; the check did not run', { output: setupFailure });

    return {
      id: request.check.id,
      argv: request.check.argv,
      exitCode: run.exitCode,
      signal: run.signal,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      output: summarizeOutput(capture, request.limits),
      limits: request.limits,
      sandbox: {
        runner: 'linux-bubblewrap',
        bwrap: binaries.bwrap,
        prlimit: binaries.prlimit,
        network: 'none',
        env: [...SANDBOX_ENV, ...(git === null ? [] : Object.keys(GIT_ENV)), ...(docker === null ? [] : DOCKER_ENV)],
        ...(docker === null ? {} : dockerRecord(docker, 'host')),
        tools: { git: git?.executable ?? null },
        setpriv: binaries.setpriv,
        runAs: { uid: runAs.uid, gid: runAs.gid },
        processBaseline,
        nestedUserNamespaces: nestedUserns,
      },
    };
  } finally {
    await removeScratch(scratch);
  }
}
