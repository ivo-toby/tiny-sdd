// Copies the page's static files next to its compiled modules in dist/web/, and the
// API contract declarations next to the daemon's own declarations (tsc does not copy .d.ts files).
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const FILES = ['index.html', 'styles.css', 'reading.css'];
const source = fileURLToPath(new URL('../web/', import.meta.url));
const target = fileURLToPath(new URL('../dist/web/', import.meta.url));
const contract = fileURLToPath(new URL('../src/api/contract.d.ts', import.meta.url));
const contractTarget = fileURLToPath(new URL('../dist/api/contract.d.ts', import.meta.url));

mkdirSync(target, { recursive: true });
for (const file of FILES) {
  copyFileSync(join(source, file), join(target, file));
}
copyFileSync(contract, contractTarget);
