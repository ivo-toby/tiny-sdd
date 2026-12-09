import { readClaudeModels } from '../conversations/claude-models.js';
import type { ProjectHub } from '../projects/hub.js';
import { piAgentDir, readPiModels } from '../projects/pi-models.js';
import { createProject, initProject, inspectPath, registerProject, setupOptions, type SetupContext } from '../projects/setup.js';
import type { Result } from '../result.js';
import { sendData, sendFailure } from './respond.js';
import type { Handler } from './router.js';
import { parseCreateBody, parseInitBody, parsePathBody, parseRegisterBody } from './setup-body.js';

/** Sends the value, or the failure with the CLI's own code and message when it refused. */
function reply<T>(response: Parameters<Handler>[0]['response'], result: Result<T>): void {
  if (result.ok) {
    sendData(response, result.value);
  } else {
    sendFailure(response, result.error);
  }
}

/** Reads nothing but the folder: what it is, with no change. A POST because the path is a body. */
export function inspectHandler(context: SetupContext, hub: ProjectHub): Handler {
  return async ({ response, body }) => {
    const path = parsePathBody(body);
    if (!path.ok) {
      sendFailure(response, path.error);
      return;
    }
    const inspected = await inspectPath(context, path.value);
    // A folder the operator just repaired by hand should not stay unavailable for up to a minute.
    await hub.revalidate();
    reply(response, inspected);
  };
}

export function optionsHandler(context: SetupContext): Handler {
  return async ({ response, body }) => {
    const path = parsePathBody(body);
    reply(response, path.ok ? await setupOptions(context, path.value) : path);
  };
}

export function createHandler(context: SetupContext): Handler {
  return async ({ response, body }) => {
    const request = parseCreateBody(body);
    reply(response, request.ok ? await createProject(context, request.value) : request);
  };
}

export function initHandler(context: SetupContext, hub: ProjectHub): Handler {
  return async ({ response, body }) => {
    const request = parseInitBody(body);
    if (!request.ok) {
      sendFailure(response, request.error);
      return;
    }
    const done = await initProject(context, request.value);
    if (done.ok) {
      await hub.revalidate();
    }
    reply(response, done);
  };
}

export function registerHandler(context: SetupContext, hub: ProjectHub): Handler {
  return async ({ response, body }) => {
    const request = parseRegisterBody(body);
    if (!request.ok) {
      sendFailure(response, request.error);
      return;
    }
    const added = await registerProject(context, request.value);
    if (added.ok) {
      await hub.reload();
    }
    reply(response, added);
  };
}

/** The provider names and model ids of Pi's `models.json`; reads no other field. */
/** The Claude models of this machine's sign-in, asked from Claude Code itself; no model is called. */
export function claudeModelsHandler(): Handler {
  return async ({ response }) => {
    reply(response, await readClaudeModels(process.env));
  };
}

export function piModelsHandler(dir: string | undefined): Handler {
  return async ({ response }) => {
    reply(response, await readPiModels(dir ?? piAgentDir(process.env)));
  };
}
