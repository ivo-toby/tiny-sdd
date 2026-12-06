import { ok, type Result } from '../result.js';
import type { ChangeCreated, ChangeListEntry, ChangeRegistered, ChangeStatus, DocName } from './change-types.js';
import { parseChangeCreated, parseChangeHelp, parseChangeList, parseChangeRegistered, parseChangeStatus } from './parse-change.js';

export interface ChangeCommands {
  changeCommands(projectPath: string): Promise<Result<readonly string[]>>;
  changeList(projectPath: string): Promise<Result<ChangeListEntry[]>>;
  changeStatus(projectPath: string, id: string): Promise<Result<ChangeStatus>>;
  changeNew(projectPath: string, id: string, title: string): Promise<Result<ChangeCreated>>;
  changeApprove(projectPath: string, request: { readonly id: string; readonly doc: DocName; readonly by: string; readonly digest: string }): Promise<Result<void>>;
  changeSkip(projectPath: string, request: { readonly id: string; readonly by: string; readonly reason: string }): Promise<Result<void>>;
  changeRegister(projectPath: string, id: string): Promise<Result<ChangeRegistered>>;
}

type Typed = <T>(projectPath: string, args: readonly string[], parse: (data: unknown) => Result<T>) => Promise<Result<T>>;

const done = (): Result<void> => ok(undefined);

/** The `tinysdd change` commands (#256). Values go as `--flag=value`, so a value that starts with `-` is never taken for a flag. */
export function changeCommands(typed: Typed): ChangeCommands {
  return {
    changeCommands: (projectPath) => typed(projectPath, ['change', '--help'], parseChangeHelp),
    changeList: (projectPath) => typed(projectPath, ['change', 'list'], parseChangeList),
    changeStatus: (projectPath, id) => typed(projectPath, ['change', 'status', `--id=${id}`], parseChangeStatus),
    changeNew: (projectPath, id, title) => typed(projectPath, ['change', 'new', `--id=${id}`, `--title=${title}`], parseChangeCreated),
    changeApprove: (projectPath, request) => typed(projectPath, ['change', 'approve', `--id=${request.id}`, `--doc=${request.doc}`, `--by=${request.by}`, `--digest=${request.digest}`], done),
    changeSkip: (projectPath, request) => typed(projectPath, ['change', 'skip', `--id=${request.id}`, '--doc=design', `--by=${request.by}`, `--reason=${request.reason}`], done),
    changeRegister: (projectPath, id) => typed(projectPath, ['change', 'register', `--id=${id}`], parseChangeRegistered),
  };
}
