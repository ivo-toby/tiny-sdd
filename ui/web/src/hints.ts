import { shellQuote } from './format.js';

/** The command that fixes a project the daemon cannot read, by the code the API gives; null when no command helps. */
export function unavailableFix(code: string, projectId: string, path: string): string | null {
  switch (code) {
    case 'PROJECT_NOT_INITIALISED':
      return `tinysdd --project ${shellQuote(path)} init`;
    case 'PROJECT_NOT_A_GIT_REPO':
      return `git -C ${shellQuote(path)} init`;
    case 'PROJECT_CONFIG_INVALID':
      return `tinysdd --project ${shellQuote(path)} config validate`;
    case 'PROJECT_PATH_MISSING':
    case 'PROJECT_NOT_A_DIRECTORY':
      return `tiny-sdd-ui project remove ${shellQuote(projectId)}`;
    default:
      return null;
  }
}

export const ADD_PROJECT_COMMAND = 'tiny-sdd-ui project add PATH';
