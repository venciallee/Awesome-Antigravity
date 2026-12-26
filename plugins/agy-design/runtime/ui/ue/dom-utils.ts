/**
 * Shared UE DOM & Escaping Utilities.
 * Canonical single source of truth deduplicating HTML escaping and form controls
 * across `canvas-app.ts`, `mobile-ui.ts`, `library-view.ts`, and `diff-view.ts`.
 */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function escapeHtmlAttr(text: string): string {
  return escapeHtml(text).replace(/'/g, '&#39;');
}

export function makeNumericProp(
  labelText: string,
  value: number,
  onCommit: (val: number) => void,
  opts?: { min?: number; max?: number; step?: number },
): HTMLElement {
  const field = document.createElement('div');
  field.className = 'prop-field';
  const label = document.createElement('label');
  label.textContent = labelText;
  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'prop-input';
  if (opts?.min !== undefined) input.min = String(opts.min);
  if (opts?.max !== undefined) input.max = String(opts.max);
  if (opts?.step !== undefined) input.step = String(opts.step);
  input.value = String(Math.round(value));
  input.addEventListener('change', () => {
    const parsed = Number(input.value);
    if (Number.isFinite(parsed)) onCommit(parsed);
  });
  field.append(label, input);
  return field;
}

export function makeTextProp(
  labelText: string,
  value: string,
  onCommit: (val: string) => void,
): HTMLElement {
  const field = document.createElement('div');
  field.className = 'prop-field';
  const label = document.createElement('label');
  label.textContent = labelText;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'prop-input';
  input.value = value;
  input.addEventListener('change', () => onCommit(input.value.trim()));
  field.append(label, input);
  return field;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to execCommand textarea copy below
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}
