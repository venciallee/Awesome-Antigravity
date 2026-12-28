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

const PLATFORM_LABELS: Readonly<Record<string, { full: string; short: string }>> = {
  ios: { full: 'iOS', short: 'iOS' },
  macos: { full: 'macOS', short: 'macOS' },
  android: { full: 'Android', short: 'Andr' },
  miniprogram: { full: 'MiniProgram', short: 'Mini' },
  web: { full: 'Web', short: 'Web' },
  deck: { full: 'Slide', short: 'Deck' },
  doc: { full: 'Doc', short: 'Doc' },
  motion: { full: 'Motion', short: 'Anim' },
  '3d': { full: '3D', short: '3D' },
};

export function formatPlatformLabel(platform: string, short = false): string {
  const key = (platform || '').trim().toLowerCase();
  const entry = PLATFORM_LABELS[key];
  if (entry) return short ? entry.short : entry.full;
  if (!key) return '';
  const titled = key.charAt(0).toUpperCase() + key.slice(1);
  return short ? titled.slice(0, 4) : titled;
}

const ELEMENT_KIND_LABELS: Readonly<Record<string, string>> = {
  rect: 'Rectangle',
  sticky: 'Sticky Note',
  text: 'Text',
  frame: 'Frame',
  btn: 'Button',
  button: 'Button',
  hdr: 'Header',
  header: 'Header',
  nav: 'Navigation',
  tab: 'Tab',
  card: 'Card',
  img: 'Image',
  image: 'Image',
  kpi: 'Metric',
  tbl: 'Table',
  table: 'Table',
  title: 'Title',
  subtitle: 'Subtitle',
  cta: 'Action Button',
};

/**
 * Convert an internal `data-ue-id` (e.g. `rect-yuqr_3`, `slide-title`) and optional live DOM node
 * into a clean human-readable label for UI headers, comment popovers, and layer lists.
 */
export function formatElementDisplayName(ueId: string, element?: Element | null): string {
  const rawText = (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (rawText.length > 0 && rawText.length <= 28) {
    return rawText;
  }
  if (element && typeof element.querySelector === 'function') {
    const heading = element.querySelector('h1, h2, h3, h4, strong');
    const headingText = (heading?.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (headingText.length > 0 && headingText.length <= 28) {
      return headingText;
    }
  }
  const explicitKind = (element?.getAttribute?.('data-ue-kind') ?? '').trim().toLowerCase();
  if (explicitKind && ELEMENT_KIND_LABELS[explicitKind]) {
    return ELEMENT_KIND_LABELS[explicitKind]!;
  }
  const cleanId = ueId.trim();
  if (!cleanId) return 'Element';
  // Match auto-generated IDs like rect-yuqr_3, sticky-ab12_4, text-9k2f
  const prefixMatch = /^([a-z]+)[-_][a-z0-9_]{3,}$/i.exec(cleanId);
  if (prefixMatch?.[1]) {
    const mapped = ELEMENT_KIND_LABELS[prefixMatch[1].toLowerCase()];
    if (mapped) return mapped;
  }
  const stripped = cleanId
    .replace(/[-_][a-z0-9_]{4,8}$/i, (m) => (/[0-9_]/.test(m) ? '' : m))
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!stripped) return 'Element';
  return stripped.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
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
