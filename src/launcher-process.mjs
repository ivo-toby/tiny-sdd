import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

// request.json's pid can outlive its launcher and be reused, so only signal a
// process whose argv is this launch's own worker-launcher.mjs invocation.
export async function isLaunchLauncher(pid, directory) {
  let cmdline;
  try {
    cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return false;
  }
  const argv = cmdline.split('\0');
  return argv.some((arg) => basename(arg) === 'worker-launcher.mjs') && argv.includes(directory);
}
