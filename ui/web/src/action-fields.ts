import type { ActionPlan, FieldName, Values } from './actions.js';

const FIELD_NAMES: Readonly<Record<FieldName, string>> = {
  by: 'Your name',
  reason: 'Note for the record',
  evidence: 'Review notes file',
  verdict: 'Verdict',
  remark: 'Your remark for the worker',
  worker: 'Worker',
};

export function fieldLabel(field: FieldName): string {
  return FIELD_NAMES[field];
}

/** The first required field that is blank, as a sentence; null when the form is complete. */
export function missingField(plan: ActionPlan, values: Values): string | null {
  const field = plan.fields.find((name) => !(plan.optional?.includes(name) ?? false) && (values[name] ?? '').trim() === '');
  if (field !== undefined) {
    return field === 'verdict' ? 'Choose a verdict.' : `${fieldLabel(field)} is required.`;
  }
  if (plan.workerChoice !== undefined && (values.worker ?? plan.workerChoice.value).trim() === '') {
    return 'Choose a worker.';
  }
  return null;
}

export function pick(values: Values, ...names: FieldName[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, (values[name] ?? '').trim()]));
}

export function taskPath(taskId: string, action: string): string {
  return `tasks/${encodeURIComponent(taskId)}/${action}`;
}
