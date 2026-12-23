import {
  clampNormalized,
  type NormalizedBounds,
  type Platform,
  type PrunedUiNode,
  type RawUiNode,
  type ScreenSize,
  type UiTreeSnapshot,
} from './types.ts';

const DEFAULT_MAX_NODES = 150;
const INTERACTIVE_ROLE_HINTS = [
  'button',
  'textfield',
  'securetextfield',
  'searchfield',
  'edittext',
  'checkbox',
  'switch',
  'toggle',
  'slider',
  'tab',
  'link',
  'cell',
  'menuitem',
  'imagebutton',
  'spinner',
  'radiobutton',
];

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function isMeaningfulNode(node: RawUiNode): boolean {
  if (!node.visible) return false;
  if (node.bounds.width <= 0.001 || node.bounds.height <= 0.001) return false;
  const hasText = Boolean(node.text?.trim() || node.label?.trim() || node.testId?.trim() || node.resourceId?.trim());
  const roleLower = node.role.toLowerCase();
  const roleLooksInteractive = INTERACTIVE_ROLE_HINTS.some((hint) => roleLower.includes(hint));
  return node.interactive || roleLooksInteractive || hasText;
}

const SOFT_KEYBOARD_MIN_CHAR_KEYS = 20;
const SOFT_KEYBOARD_MAX_ROWS_ABOVE_SPACE = 3;
const SOFT_KEYBOARD_ROW_TOLERANCE = 0.5;
/** iOS system keyboard ids. They stay the same in every language, while the labels are localized. */
const SOFT_KEYBOARD_HELPER_IDS = new Set(['shift', 'more', 'emoji', 'space', 'dictation']);

/**
 * Drops iOS system keyboard keys so they do not use up a compact node budget; the agent enters text
 * with `type`, not key taps. Keeps the submit and delete keys, which act on the field directly.
 * Returns the input unchanged unless the system `space` + `delete` ids and a full set of character
 * keys are present, so in-app PIN pads, calculators, and letter boards are never hidden.
 */
export function omitSoftKeyboardKeys(nodes: RawUiNode[]): RawUiNode[] {
  const space = nodes.find((node) => node.testId === 'space' && node.interactive && node.visible);
  if (!space || !nodes.some((node) => node.testId === 'delete' && node.interactive)) return nodes;

  const rowHeight = space.bounds.height;
  const rowsAboveSpace = (node: RawUiNode) => (space.bounds.y - node.bounds.y) / rowHeight;
  const isInKeyRows = (node: RawUiNode) =>
    Math.abs(rowsAboveSpace(node) - SOFT_KEYBOARD_MAX_ROWS_ABOVE_SPACE / 2) <=
    SOFT_KEYBOARD_MAX_ROWS_ABOVE_SPACE / 2 + SOFT_KEYBOARD_ROW_TOLERANCE;
  const isCharKey = (node: RawUiNode) =>
    node.interactive && !node.testId && [...(node.label?.trim() ?? '')].length === 1 && isInKeyRows(node);
  if (nodes.filter(isCharKey).length < SOFT_KEYBOARD_MIN_CHAR_KEYS) return nodes;

  // Only the system globe / dictation strip can sit below the space row.
  const isBelowSpaceRow = (node: RawUiNode) => rowsAboveSpace(node) < -SOFT_KEYBOARD_ROW_TOLERANCE;
  const isHelperKey = (node: RawUiNode) => SOFT_KEYBOARD_HELPER_IDS.has(node.testId ?? '') && isInKeyRows(node);
  return nodes.filter((node) => !isCharKey(node) && !isHelperKey(node) && !isBelowSpaceRow(node));
}

function formatNodeLine(node: PrunedUiNode): string {
  const parts: string[] = [node.ref, `[${node.role}]`];
  const display = node.label || node.text;
  if (display) {
    const clean = display.replace(/\s+/g, ' ').trim().slice(0, 60);
    parts.push(`"${clean}"`);
  }
  if (node.testId) {
    parts.push(`id=${node.testId}`);
  }
  parts.push(`center=[${node.center[0]},${node.center[1]}]`);
  return parts.join(' ');
}

export function pruneUiTree(
  rawNodes: RawUiNode[],
  options: {
    platform: Platform;
    deviceId: string;
    treeVersion: number;
    filter?: string;
    maxNodes?: number;
    /** Number of the first ref. */
    firstRef?: number;
  },
): UiTreeSnapshot {
  const maxNodes = Math.max(1, Math.min(options.maxNodes ?? DEFAULT_MAX_NODES, DEFAULT_MAX_NODES));
  const filterLower = options.filter?.trim().toLowerCase();
  const firstRef = options.firstRef ?? 1;

  const filtered = rawNodes.filter((node) => {
    if (!isMeaningfulNode(node)) return false;
    if (!filterLower) return true;
    const haystack = [node.role, node.label, node.text, node.testId, node.resourceId]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(filterLower);
  });

  const truncated = filtered.length > maxNodes;
  const selected = filtered.slice(0, maxNodes);

  const nodes: PrunedUiNode[] = selected.map((node, idx) => {
    const x = round3(clampNormalized(node.bounds.x));
    const y = round3(clampNormalized(node.bounds.y));
    const width = round3(clampNormalized(node.bounds.width));
    const height = round3(clampNormalized(node.bounds.height));
    const cx = round3(clampNormalized(x + width / 2));
    const cy = round3(clampNormalized(y + height / 2));

    return {
      ref: `@e${firstRef + idx}`,
      role: node.role,
      label: node.label?.trim() || undefined,
      text: node.text?.trim() || undefined,
      testId: node.testId?.trim() || node.resourceId?.trim() || undefined,
      bounds: { x, y, width, height },
      center: [cx, cy],
    };
  });

  return {
    platform: options.platform,
    deviceId: options.deviceId,
    treeVersion: options.treeVersion,
    capturedAt: new Date().toISOString(),
    totalRawNodes: rawNodes.length,
    returnedNodes: nodes.length,
    truncated,
    nodes,
    formattedLines: nodes.map(formatNodeLine),
  };
}

/**
 * Parses Android `uiautomator dump` XML into normalized RawUiNode records.
 */
export function parseAndroidUiAutomatorXml(xml: string, screen: ScreenSize): RawUiNode[] {
  const nodes: RawUiNode[] = [];
  const tagRegex = /<node\s+([^>]+?)\/?>/g;
  const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  const boundsRegex = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/;

  const decodeEntities = (s: string) =>
    s
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');

  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(xml)) !== null) {
    const attrs: Record<string, string> = {};
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(match[1] ?? '')) !== null) {
      if (attrMatch[1]) {
        attrs[attrMatch[1]] = decodeEntities(attrMatch[2] ?? '');
      }
    }

    const bMatch = boundsRegex.exec(attrs.bounds ?? '');
    if (!bMatch) continue;
    const x1 = Number(bMatch[1]);
    const y1 = Number(bMatch[2]);
    const x2 = Number(bMatch[3]);
    const y2 = Number(bMatch[4]);
    const widthPx = Math.max(0, x2 - x1);
    const heightPx = Math.max(0, y2 - y1);

    const bounds: NormalizedBounds = {
      x: screen.width > 0 ? clampNormalized(x1 / screen.width) : 0,
      y: screen.height > 0 ? clampNormalized(y1 / screen.height) : 0,
      width: screen.width > 0 ? clampNormalized(widthPx / screen.width) : 0,
      height: screen.height > 0 ? clampNormalized(heightPx / screen.height) : 0,
    };

    const className = attrs.class ?? 'View';
    const shortRole = className.includes('.') ? className.split('.').pop() ?? className : className;
    const interactive =
      attrs.clickable === 'true' ||
      attrs['long-clickable'] === 'true' ||
      attrs.checkable === 'true' ||
      attrs.scrollable === 'true' ||
      attrs.focusable === 'true';

    nodes.push({
      role: shortRole,
      text: attrs.text || undefined,
      label: attrs['content-desc'] || undefined,
      resourceId: attrs['resource-id'] || undefined,
      visible: attrs['visible-to-user'] !== 'false' && widthPx > 0 && heightPx > 0,
      enabled: attrs.enabled !== 'false',
      interactive,
      bounds,
    });
  }

  return nodes;
}

interface GenericIosNode {
  type?: string;
  role?: string;
  AXType?: string;
  label?: string;
  AXLabel?: string;
  title?: string;
  value?: string | number;
  AXValue?: string | number;
  identifier?: string;
  AXUniqueId?: string;
  testId?: string;
  enabled?: boolean;
  visible?: boolean;
  frame?: { x?: number; y?: number; width?: number; height?: number };
  bounds?: { x?: number; y?: number; width?: number; height?: number };
  children?: GenericIosNode[];
}

/**
 * Parses iOS accessibility JSON (serve-sim / idb / Accessibility Inspector shape)
 * into normalized RawUiNode records.
 */
export function parseIosAccessibilityTree(
  payload: unknown,
  screen: ScreenSize,
): RawUiNode[] {
  const out: RawUiNode[] = [];

  const visit = (item: GenericIosNode) => {
    const role = item.role ?? item.type ?? item.AXType ?? 'Element';
    const rect = item.bounds ?? item.frame;
    if (rect && typeof rect.x === 'number' && typeof rect.y === 'number') {
      const w = rect.width ?? 0;
      const h = rect.height ?? 0;
      const alreadyNormalized =
        rect.x >= 0 && rect.x <= 1 &&
        rect.y >= 0 && rect.y <= 1 &&
        w >= 0 && w <= 1 &&
        h >= 0 && h <= 1;

      const bounds: NormalizedBounds = alreadyNormalized
        ? { x: rect.x, y: rect.y, width: w, height: h }
        : {
            x: screen.width > 0 ? clampNormalized(rect.x / screen.width) : 0,
            y: screen.height > 0 ? clampNormalized(rect.y / screen.height) : 0,
            width: screen.width > 0 ? clampNormalized(w / screen.width) : 0,
            height: screen.height > 0 ? clampNormalized(h / screen.height) : 0,
          };

      const roleLower = role.toLowerCase();
      const interactive = INTERACTIVE_ROLE_HINTS.some((hint) => roleLower.includes(hint));

      out.push({
        role,
        label: item.label ?? item.AXLabel ?? item.title ?? undefined,
        text: typeof item.value === 'string' || typeof item.value === 'number'
          ? String(item.value)
          : typeof item.AXValue === 'string' || typeof item.AXValue === 'number'
            ? String(item.AXValue)
            : undefined,
        testId: item.testId ?? item.identifier ?? item.AXUniqueId ?? undefined,
        visible: item.visible !== false && bounds.width > 0 && bounds.height > 0,
        enabled: item.enabled !== false,
        interactive,
        bounds,
      });
    }

    if (Array.isArray(item.children)) {
      for (const child of item.children) {
        if (child && typeof child === 'object') {
          visit(child);
        }
      }
    }
  };

  if (Array.isArray(payload)) {
    for (const entry of payload) {
      if (entry && typeof entry === 'object') visit(entry as GenericIosNode);
    }
  } else if (payload && typeof payload === 'object') {
    visit(payload as GenericIosNode);
  }

  return out;
}

export class StaleRefError extends Error {
  readonly code = 'STALE_REF';
  constructor(message: string) {
    super(message);
    this.name = 'StaleRefError';
  }
}

export class UiTreeCache {
  /** The newest tree of each device. testId and text are looked up here. */
  private readonly latest = new Map<string, UiTreeSnapshot>();
  /** The tree the agent was last given. Only this one resolves refs. */
  private readonly listed = new Map<string, UiTreeSnapshot>();
  private versionCounter = 0;
  private listedRefs = 0;

  private key(platform: Platform, deviceId: string): string {
    return `${platform}:${deviceId}`;
  }

  nextVersion(): number {
    this.versionCounter += 1;
    return this.versionCounter;
  }

  /** Pass it to `pruneUiTree` for a tree that the agent receives, so that no ref is ever used twice. */
  nextRef(): number {
    return this.listedRefs + 1;
  }

  /** Stores a tree whose refs the agent receives. */
  set(snapshot: UiTreeSnapshot): void {
    this.setUnlisted(snapshot);
    this.listedRefs += snapshot.nodes.length;
    this.listed.set(this.key(snapshot.platform, snapshot.deviceId), snapshot);
  }

  /** Stores a tree that the agent does not receive. Refs keep their meaning, or stay stale. */
  setUnlisted(snapshot: UiTreeSnapshot): void {
    this.latest.set(this.key(snapshot.platform, snapshot.deviceId), snapshot);
  }

  get(platform: Platform, deviceId: string): UiTreeSnapshot | undefined {
    return this.latest.get(this.key(platform, deviceId));
  }

  /** The page may have changed, so nothing read before resolves any more. */
  invalidate(platform: Platform, deviceId: string): void {
    this.latest.delete(this.key(platform, deviceId));
    this.listed.delete(this.key(platform, deviceId));
  }

  resolveNode(
    platform: Platform,
    deviceId: string,
    selector: { ref?: string; text?: string; testId?: string },
  ): PrunedUiNode {
    const snap = selector.ref ? this.listed.get(this.key(platform, deviceId)) : this.get(platform, deviceId);
    if (!snap) {
      throw new StaleRefError(
        `No current UI tree for ${platform}:${deviceId}. Call mobile_ui_tree first to refresh element refs.`,
      );
    }

    if (selector.ref) {
      const normalizedRef = selector.ref.startsWith('@') ? selector.ref : `@${selector.ref}`;
      const match = snap.nodes.find((n) => n.ref === normalizedRef);
      if (!match) {
        throw new StaleRefError(
          `Element ref "${normalizedRef}" was not found in UI tree v${snap.treeVersion}. Call mobile_ui_tree to refresh.`,
        );
      }
      return match;
    }

    if (selector.testId) {
      const target = selector.testId.toLowerCase();
      const match = snap.nodes.find((n) => n.testId?.toLowerCase() === target || n.testId?.toLowerCase().includes(target));
      if (!match) {
        throw new StaleRefError(
          `Element with testId "${selector.testId}" not found in UI tree v${snap.treeVersion}. Call mobile_ui_tree to refresh.`,
        );
      }
      return match;
    }

    if (selector.text) {
      const target = selector.text.toLowerCase();
      const exact = snap.nodes.find(
        (n) => n.label?.toLowerCase() === target || n.text?.toLowerCase() === target,
      );
      if (exact) return exact;
      const partial = snap.nodes.find(
        (n) => n.label?.toLowerCase().includes(target) || n.text?.toLowerCase().includes(target),
      );
      if (partial) return partial;
      throw new StaleRefError(
        `Element with text "${selector.text}" not found in UI tree v${snap.treeVersion}. Call mobile_ui_tree to refresh.`,
      );
    }

    throw new Error('resolveNode requires at least one of ref, testId, or text.');
  }
}
