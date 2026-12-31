import type { Task } from '../../src/api/contract.js';
import type { ProjectView } from './model.js';

export interface WorkerChoice {
  readonly options: readonly { readonly value: string; readonly label: string }[];
  /** The worker selected before the operator picks another: the task's worker, else the project default. */
  readonly value: string;
}

/** The worker picker of a start action; undefined when the project has at most one worker. */
export function workerChoiceOf(view: ProjectView | undefined, task: Task): WorkerChoice | undefined {
  if (view === undefined) {
    return undefined;
  }
  const entries = Object.entries(view.workers);
  if (entries.length <= 1) {
    return undefined;
  }
  const defaultName = entries.find(([, info]) => info.isDefault === true)?.[0] ?? '';
  const selected = task.worker ?? defaultName;
  const options = entries.map(([name, info]) => ({ value: name, label: `${name} (${info.model})${info.isDefault === true ? ' - default' : ''}` }));
  if (selected !== '' && !options.some((option) => option.value === selected)) {
    options.unshift({ value: selected, label: `${selected} (not in the project config)` });
  }
  return { value: selected, options };
}

/** The worker the operator picked, or the preselected one; empty when there is no picker or no selection. */
export function chosenWorker(workerChoice: WorkerChoice | undefined, value: string | undefined): Record<string, string> {
  if (workerChoice === undefined) {
    return {};
  }
  const chosen = (value ?? workerChoice.value).trim();
  return chosen === '' ? {} : { worker: chosen };
}
