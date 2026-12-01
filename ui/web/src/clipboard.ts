export type CopyOutcome = 'copied' | 'manual';

function selectText(node: Element): void {
  const selection = window.getSelection();
  if (selection === null) {
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** The old copy command is deprecated in the typings but is the only way to copy on plain HTTP, so it is looked up at run time. */
function runCopyCommand(): boolean {
  const command: unknown = Reflect.get(document, 'execCommand');
  if (typeof command !== 'function') {
    return false;
  }
  try {
    return Reflect.apply(command, document, ['copy']) === true;
  } catch {
    return false;
  }
}

/** `execCommand('copy')` on a temporary textarea; works on plain HTTP, where `navigator.clipboard` does not exist. It must run inside the click handler. */
function copyWithTextarea(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.className = 'offscreen';
  document.body.append(area);
  area.select();
  const done = runCopyCommand();
  area.remove();
  return done;
}

function hasWriteText(value: unknown): value is { writeText(text: string): Promise<void> } {
  return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'writeText') === 'function';
}

/**
 * Puts `text` on the clipboard. "copied" only when a copy really happened; otherwise the text of `source`
 * is selected so the operator can press Ctrl+C. The synchronous fallback runs first when the async API is missing,
 * so the browser still sees the user gesture.
 */
export async function copyText(text: string, source: Element): Promise<CopyOutcome> {
  const api: unknown = Reflect.get(navigator, 'clipboard');
  if (hasWriteText(api)) {
    try {
      await api.writeText(text);
      return 'copied';
    } catch {
      // Fall through: permission refused or no secure context.
    }
  }
  if (copyWithTextarea(text)) {
    return 'copied';
  }
  selectText(source);
  return 'manual';
}

export function copyLabel(outcome: CopyOutcome): string {
  return outcome === 'copied' ? 'Copied' : 'Press ⌘C / Ctrl+C';
}
