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
copyFileSync(fileURLToPath(new URL('../src/api/conversation-contract.d.ts', import.meta.url)), fileURLToPath(new URL('../dist/api/conversation-contract.d.ts', import.meta.url)));

copyFileSync(fileURLToPath(new URL('../src/api/review-contract.d.ts', import.meta.url)), fileURLToPath(new URL('../dist/api/review-contract.d.ts', import.meta.url)));

// The controlling agent's system prompt addition ships next to the compiled conversation code.
const promptSource = fileURLToPath(new URL('../src/conversations/controller-prompt.md', import.meta.url));
const promptTarget = fileURLToPath(new URL('../dist/conversations/controller-prompt.md', import.meta.url));
mkdirSync(fileURLToPath(new URL('../dist/conversations/', import.meta.url)), { recursive: true });
copyFileSync(promptSource, promptTarget);

// The reviewer's system prompt ships next to the compiled review code.
mkdirSync(fileURLToPath(new URL('../dist/review/', import.meta.url)), { recursive: true });
copyFileSync(fileURLToPath(new URL('../src/review/reviewer-prompt.md', import.meta.url)), fileURLToPath(new URL('../dist/review/reviewer-prompt.md', import.meta.url)));
copyFileSync(fileURLToPath(new URL('../src/api/settings-contract.d.ts', import.meta.url)), fileURLToPath(new URL('../dist/api/settings-contract.d.ts', import.meta.url)));
copyFileSync(fileURLToPath(new URL('../src/api/feature-contract.d.ts', import.meta.url)), fileURLToPath(new URL('../dist/api/feature-contract.d.ts', import.meta.url)));
copyFileSync(fileURLToPath(new URL('../src/api/interview-contract.d.ts', import.meta.url)), fileURLToPath(new URL('../dist/api/interview-contract.d.ts', import.meta.url)));

// The document loop's prompts ship next to the compiled feature code.
mkdirSync(fileURLToPath(new URL('../dist/features/', import.meta.url)), { recursive: true });
for (const name of ['writer-prompt.md', 'doc-reviewer-prompt.md', 'interview-prompt.md']) {
  copyFileSync(fileURLToPath(new URL(`../src/features/${name}`, import.meta.url)), fileURLToPath(new URL(`../dist/features/${name}`, import.meta.url)));
}
