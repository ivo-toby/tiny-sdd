import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export const SKILL_PLUGIN = 'tinysdd-ui';

export interface SkillPlugin {
  /** The folder to give the SDK as a local plugin. */
  readonly path: string;
  /** The name to enable in the SDK's `skills` option. */
  readonly skill: string;
  readonly remove: () => void;
}

/**
 * The SDK loads skills from settings folders and plugins; settings are off here, so the one skill is offered as a tiny plugin
 * that links to the skill folder (a folder with a `SKILL.md`). The plugin lives in a private temporary folder until `remove`.
 */
export function makeSkillPlugin(skillPath: string): SkillPlugin {
  const path = mkdtempSync(join(tmpdir(), 'tiny-sdd-claude-'));
  const name = basename(skillPath);
  mkdirSync(join(path, '.claude-plugin'));
  writeFileSync(join(path, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: SKILL_PLUGIN, version: '0.0.0', description: 'The TinySDD skill for the controlling agent of tiny-sdd-ui.' })}\n`);
  mkdirSync(join(path, 'skills'));
  symlinkSync(skillPath, join(path, 'skills', name), 'dir');
  return { path, skill: `${SKILL_PLUGIN}:${name}`, remove: () => { rmSync(path, { recursive: true, force: true }); } };
}
