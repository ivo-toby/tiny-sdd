import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { HTML_CSP, HTTP_OK, sendError } from './respond.js';

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const INDEX = 'index.html';
/** The first segment of the page's own routes (`/p/:project/t/:task`); what follows is an id, which may contain a dot. */
const PAGE_ROOTS: readonly string[] = ['p'];
const HTTP_UNAVAILABLE = 503;
const NOT_BUILT = 'The tiny-sdd-ui page is not built yet. Run the web build in ui/ to create dist/web/.\n';

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function cleanSegments(rawPath: string): string[] | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return undefined;
  }
  const parts = decoded.split('/').filter((part) => part !== '');
  return parts.some((part) => part.startsWith('.')) ? undefined : parts;
}

async function regularFileInside(root: string, path: string): Promise<string | undefined> {
  try {
    const real = await realpath(path);
    return inside(root, real) && (await stat(real)).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

interface Served {
  readonly file: string;
  readonly type: string;
  readonly size: number;
}

function sendFile(request: IncomingMessage, response: ServerResponse, served: Served): void {
  const html = served.type.startsWith('text/html');
  response.writeHead(HTTP_OK, {
    'content-type': served.type,
    'content-length': served.size,
    'cache-control': 'no-cache',
    ...(html ? { 'content-security-policy': HTML_CSP } : {}),
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = createReadStream(served.file);
  stream.on('error', () => {
    response.destroy();
  });
  stream.pipe(response);
}

async function serve(request: IncomingMessage, response: ServerResponse, file: string): Promise<boolean> {
  const type = MIME[extname(file).toLowerCase()];
  if (type === undefined) {
    return false;
  }
  sendFile(request, response, { file, type, size: (await stat(file)).size });
  return true;
}

function isPageRoute(segments: readonly string[]): boolean {
  return PAGE_ROOTS.includes(segments[0] ?? '');
}

/** The page's own routes always get index.html, whatever the id at their end looks like; elsewhere a name with an extension is a file or nothing. */
async function pickTarget(root: string, segments: readonly string[]): Promise<string | undefined> {
  if (isPageRoute(segments)) {
    return regularFileInside(root, join(root, INDEX));
  }
  const exact = segments.length === 0 ? undefined : await regularFileInside(root, join(root, ...segments));
  if (exact !== undefined || extname(segments.at(-1) ?? '') !== '') {
    return exact;
  }
  return regularFileInside(root, join(root, INDEX));
}

async function realRootOf(root: string): Promise<string | undefined> {
  try {
    return await realpath(root);
  } catch {
    return undefined;
  }
}

/** Files of the built page; `/` and any extensionless unknown path get index.html. */
export async function serveStatic(request: IncomingMessage, response: ServerResponse, root: string, rawPath: string): Promise<void> {
  const segments = cleanSegments(rawPath);
  const realRoot = await realRootOf(root);
  if (realRoot === undefined) {
    notBuilt(response, segments?.length === 0);
    return;
  }
  const target = segments === undefined ? undefined : await pickTarget(realRoot, segments);
  if (target === undefined || !(await serve(request, response, target))) {
    sendError(response, 'NOT_FOUND', 'Not found');
  }
}

function notBuilt(response: ServerResponse, isRoot: boolean): void {
  if (!isRoot) {
    sendError(response, 'NOT_FOUND', 'Not found');
    return;
  }
  response.writeHead(HTTP_UNAVAILABLE, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(NOT_BUILT),
    'cache-control': 'no-store',
  });
  response.end(NOT_BUILT);
}
