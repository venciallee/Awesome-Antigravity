/**
 * Pure Protocol Adapters, CSS Cascade Formatters, Hashing & Layer Classification.
 * Zero DOM-controller coupling — 100% unit-testable in headless Node.
 */

import type { Rect2D } from '../camera.ts';
import type { DiffPairPayload, StructuralDiffItem } from '../diff-view.ts';
import type { ProjectSummaryItem } from '../library-view.ts';
import type { DesignOp, ModelContextBlock } from '../rpc-client.ts';
import type {
  BoardManifestItem,
  ElementAnchorRecord,
  LayerKind,
  TweakControlSpec,
} from './types.ts';

export function fnv1aHash32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalize server `ProjectSummary` (`{ slug, designDir, approvedCount, draftCount }`)
 * or pre-normalized `ProjectSummaryItem` (`{ id, rootPath, statusCounts }`) cleanly.
 */
export function normalizeServerProjectSummary(raw: Record<string, unknown>): ProjectSummaryItem {
  const id = String(raw.id ?? raw.slug ?? 'default');
  const title = String(raw.title ?? raw.slug ?? 'Workspace');
  const rawDesignDir = typeof raw.designDir === 'string' ? raw.designDir : '';
  const derivedRoot = rawDesignDir.replace(/[/\\]\.design[/\\]?$/, '') || rawDesignDir || '.';
  const rootPath = typeof raw.rootPath === 'string' && raw.rootPath ? raw.rootPath : derivedRoot;
  const statusCounts =
    raw.statusCounts && typeof raw.statusCounts === 'object'
      ? (raw.statusCounts as ProjectSummaryItem['statusCounts'])
      : {
          approved: typeof raw.approvedCount === 'number' ? raw.approvedCount : 0,
          draft: typeof raw.draftCount === 'number' ? raw.draftCount : 0,
        };

  return {
    id,
    title,
    rootPath,
    boardCount: typeof raw.boardCount === 'number' ? raw.boardCount : 0,
    statusCounts,
    activePacks: Array.isArray(raw.activePacks)
      ? raw.activePacks.filter((x): x is string => typeof x === 'string')
      : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

/**
 * Normalize server `StructuralDiffEntry[]` (`kind: 'added'|'removed'|'changed'` with
 * `tagBefore/tagAfter`, `textBefore/textAfter`, `styleBefore/styleAfter`) into UI `StructuralDiffItem[]`.
 */
export function normalizeServerStructuralDiff(rawList: unknown): StructuralDiffItem[] {
  if (!Array.isArray(rawList)) return [];
  const items: StructuralDiffItem[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const ueId = String(rec.ueId ?? '');
    if (!ueId) continue;

    if (
      typeof rec.label === 'string' &&
      (rec.kind === 'text' || rec.kind === 'style' || rec.kind === 'geometry')
    ) {
      items.push(rec as unknown as StructuralDiffItem);
      continue;
    }

    const kind = String(rec.kind ?? 'changed');
    const tagBefore = typeof rec.tagBefore === 'string' ? rec.tagBefore : '';
    const tagAfter = typeof rec.tagAfter === 'string' ? rec.tagAfter : '';
    const textBefore = typeof rec.textBefore === 'string' ? rec.textBefore : '';
    const textAfter = typeof rec.textAfter === 'string' ? rec.textAfter : '';
    const styleBefore = typeof rec.styleBefore === 'string' ? rec.styleBefore : '';
    const styleAfter = typeof rec.styleAfter === 'string' ? rec.styleAfter : '';
    const label =
      typeof rec.label === 'string' && rec.label
        ? rec.label
        : `${tagAfter || tagBefore || 'el'}#${ueId}`;

    if (kind === 'added') {
      items.push({
        ueId,
        kind: 'added',
        label,
        after: typeof rec.after === 'string' ? rec.after : textAfter || styleAfter || tagAfter || 'added',
      });
    } else if (kind === 'removed') {
      items.push({
        ueId,
        kind: 'removed',
        label,
        before: typeof rec.before === 'string' ? rec.before : textBefore || styleBefore || tagBefore || 'removed',
      });
    } else {
      let emitted = false;
      if (textBefore !== textAfter) {
        items.push({ ueId, kind: 'text', label, before: textBefore, after: textAfter });
        emitted = true;
      }
      if (styleBefore !== styleAfter) {
        items.push({ ueId, kind: 'style', label, before: styleBefore, after: styleAfter });
        emitted = true;
      }
      if (!emitted) {
        items.push({
          ueId,
          kind: 'style',
          label,
          before: typeof rec.before === 'string' ? rec.before : tagBefore || undefined,
          after: typeof rec.after === 'string' ? rec.after : tagAfter || undefined,
        });
      }
    }
  }

  return items;
}

/**
 * Normalize server `design_app_get_diff_pair` payload (`before`/`after` OR `left`/`right`)
 * into `DiffPairPayload` consumed by `DiffViewController`.
 */
export function normalizeServerDiffPair(
  sc: Record<string, unknown>,
  fallback: {
    mode: 'git' | 'boards' | 'live';
    leftLabel: string;
    rightLabel: string;
    boardWidth?: number;
    boardHeight?: number;
  },
): DiffPairPayload {
  const left = (sc.before ?? sc.left ?? {}) as Record<string, unknown>;
  const right = (sc.after ?? sc.right ?? {}) as Record<string, unknown>;
  const mode = (sc.mode === 'git' || sc.mode === 'boards' || sc.mode === 'live'
    ? sc.mode
    : fallback.mode) as 'git' | 'boards' | 'live';

  const rightImg = typeof right.imageDataUri === 'string' ? right.imageDataUri : undefined;
  const leftImg = typeof left.imageDataUri === 'string' ? left.imageDataUri : undefined;

  return {
    mode,
    leftLabel: typeof left.label === 'string' && left.label ? left.label : fallback.leftLabel,
    rightLabel: typeof right.label === 'string' && right.label ? right.label : fallback.rightLabel,
    ...(typeof left.boardId==='string'&&(left.surfaceMode==='dark'||left.surfaceMode==='light')
      ?{leftSurface:{boardId:left.boardId,mode:left.surfaceMode}}:{}),
    ...(typeof right.boardId==='string'&&(right.surfaceMode==='dark'||right.surfaceMode==='light')
      ?{rightSurface:{boardId:right.boardId,mode:right.surfaceMode}}:{}),
    leftHtml: typeof left.html === 'string' ? left.html : undefined,
    rightHtml: mode === 'live' && rightImg ? undefined : typeof right.html === 'string' ? right.html : undefined,
    leftCss: typeof left.css === 'string' ? left.css : undefined,
    rightCss: typeof right.css === 'string' ? right.css : undefined,
    leftImageDataUri: leftImg,
    rightImageDataUri: rightImg,
    boardWidth: fallback.boardWidth,
    boardHeight: fallback.boardHeight,
    structuralItems: Array.isArray(sc.structuralDiff)
      ? normalizeServerStructuralDiff(sc.structuralDiff)
      : undefined,
  };
}

/** Convert internal Undo/Redo DesignOp into flat server ApplyOp wire format (`runtime/src/types.ts`). */
export function toServerApplyOp(op: DesignOp): Record<string, unknown> {
  const p = op.payload;
  switch (op.type) {
    case 'board.move':
      return { type: 'board.move', boardId: op.boardId, x: p.x, y: p.y };
    case 'board.resize':
      return { type: 'board.resize', boardId: op.boardId, w: p.w, h: p.h };
    case 'board.delete':
      return { type: 'board.delete', boardId: op.boardId };
    case 'edge.upsert':
      return { type: 'edge.upsert', edge: p.edge };
    case 'edge.delete':
      return { type: 'edge.delete', edgeId: p.edgeId };
    case 'el.setText':
      return {
        type: 'el.setText',
        boardId: op.boardId,
        ueId: op.ueId,
        text: p.text,
        expectedContentHash: p.expectedContentHash,
      };
    case 'el.setStyle':
      return {
        type: 'el.setStyle',
        boardId: op.boardId,
        ueId: op.ueId,
        styles: p.styles,
        expectedContentHash: p.expectedContentHash,
      };
    case 'el.insert':
      return {
        type: 'el.insert',
        boardId: op.boardId,
        ...(p.parentUeId ? { parentUeId: p.parentUeId } : {}),
        elementKind: p.elementKind,
        ...(op.ueId || p.ueId ? { ueId: op.ueId ?? p.ueId } : {}),
        ...(p.text !== undefined ? { text: p.text } : {}),
        ...(p.styles ? { styles: p.styles } : {}),
        ...(p.expectedContentHash ? { expectedContentHash: p.expectedContentHash } : {}),
      };
    case 'el.delete':
      return {
        type: 'el.delete',
        boardId: op.boardId,
        ueId: op.ueId,
        ...(p.expectedContentHash ? { expectedContentHash: p.expectedContentHash } : {}),
      };
    case 'el.toggleLock':
      return {
        type: 'el.toggleLock',
        boardId: op.boardId,
        ueId: op.ueId,
        locked: Boolean(p.locked),
        ...(p.expectedContentHash ? { expectedContentHash: p.expectedContentHash } : {}),
      };
    case 'token.set':
      return { type: 'token.set', tokenPath: p.tokenPath ?? p.key, cssVar: p.cssVar, value: p.value };
    case 'tweak.set':
      return { type: 'tweak.set', key: p.key, value: p.value };
    case 'comment.upsert':
      return { type: 'comment.upsert', thread: p.thread };
    case 'page.upsert':
      return { type: 'page.upsert', page: p.page };
    case 'page.delete':
      return { type: 'page.delete', pageId: p.pageId };
    case 'board.setStatus':
      return { type: 'board.setStatus', boardId: op.boardId, status: p.status };
    case 'camera.set':
      return { type: 'camera.set', camera: p.camera };
    case 'packs.set':
      return { type: 'packs.set', activePacks: p.activePacks };
    default:
      return { type: op.type, boardId: op.boardId, ueId: op.ueId, ...p };
  }
}

/** Build compact `<mentioned-element>` ModelContext block for Antigravity `app.updateModelContext()`. */
export function buildMentionedElementContextBlock(params: {
  board: BoardManifestItem;
  anchor: ElementAnchorRecord;
  layerName: string;
  rect: Rect2D;
  styleSummary: string;
  commentText?: string;
}): ModelContextBlock {
  const { board, anchor, layerName, rect, styleSummary, commentText } = params;
  const lines = [
    '<mentioned-element>',
    `board: ${board.id} ("${board.label}", file: .design/${board.file})`,
    `ue_id: ${anchor.ueId}`,
    `ast_path: ${anchor.astPath}`,
    `rect: ${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.w)}x${Math.round(rect.h)}`,
    `style: ${styleSummary}`,
  ];
  if (commentText) {
    lines.push(`comment: ${commentText}`);
  }
  lines.push('</mentioned-element>');

  return {
    type: 'text',
    text: lines.join('\n'),
    _meta: {
      'com.google.antigravity/ui': {
        label: `${board.label} › ${layerName}`,
        description: commentText || `${anchor.ueId} (${Math.round(rect.w)}×${Math.round(rect.h)})`,
        group: { label: 'Design Selection' },
      },
    },
  };
}

/**
 * Render an element's override CSS block inside a Shadow Root (`<style id="ue-overrides">`)
 * using `@layer overrides` so edits stay surgical and never corrupt Tailwind/semantic classes.
 */
export function formatOverrideCssBlock(overridesByUeId: ReadonlyMap<string, Record<string, string>>): string {
  const rules: string[] = [];
  for (const [ueId, styles] of overridesByUeId.entries()) {
    const decls: string[] = [];
    for (const [prop, val] of Object.entries(styles)) {
      if (val !== '') decls.push(`${prop}: ${val};`);
    }
    if (decls.length > 0) {
      rules.push(`[data-ue-id="${ueId.replace(/"/g, '\\"')}"] { ${decls.join(' ')} }`);
    }
  }
  return `@layer overrides {\n${rules.join('\n')}\n}`;
}

/** Build `@layer tweaks` CSS block from current Tweaks controls. */
export function formatTweaksCssBlock(controls: readonly TweakControlSpec[]): string {
  const decls: string[] = [];
  for (let i = 0; i < controls.length; i++) {
    const c = controls[i];
    if (!c || !c.cssVar) continue;
    const raw = typeof c.value === 'number' && c.unit ? `${c.value}${c.unit}` : String(c.value);
    decls.push(`${c.cssVar}: ${raw};`);
  }
  return `@layer tweaks {\n  :host, :root { ${decls.join(' ')} }\n}`;
}

export function classifyLayerKind(el: Element, tag: string, cs: CSSStyleDeclaration): LayerKind {
  if (el.hasAttribute('data-ue-component')) return 'component';
  if (tag === 'svg') return 'vector';
  if (tag === 'img' || tag === 'picture' || tag === 'video' || tag === 'canvas') return 'image';
  if (
    tag === 'button' ||
    tag === 'input' ||
    tag === 'select' ||
    tag === 'textarea' ||
    tag === 'a' ||
    el.getAttribute('role') === 'button'
  ) {
    return 'control';
  }
  if (cs.display.includes('flex') || cs.display.includes('grid')) return 'auto-layout';
  if (
    tag === 'p' ||
    tag === 'span' ||
    tag === 'label' ||
    /^h[1-6]$/.test(tag) ||
    (el.children.length === 0 && (el.textContent?.trim().length ?? 0) > 0)
  ) {
    return 'text';
  }
  return 'frame';
}

export function deriveLayerName(el: Element, tag: string): string {
  const custom =
    el.getAttribute('data-ue-name') ||
    el.getAttribute('data-ue-component') ||
    el.getAttribute('aria-label');
  if (custom) return custom;
  const text = el.children.length === 0 ? el.textContent?.trim() : '';
  if (text) return text.length > 22 ? `${text.slice(0, 21)}…` : text;
  const kindAttr = (el.getAttribute('data-ue-kind') || '').trim().toLowerCase();
  const kindMap: Record<string, string> = {
    rect: 'Rectangle',
    sticky: 'Sticky Note',
    text: 'Text',
    frame: 'Frame',
  };
  if (kindAttr && kindMap[kindAttr]) return kindMap[kindAttr]!;
  const ueId = el.getAttribute('data-ue-id');
  if (ueId) {
    const autoPrefix = /^(rect|sticky|text|frame)[-_][a-z0-9_]{3,}$/i.exec(ueId.trim());
    if (autoPrefix?.[1] && kindMap[autoPrefix[1].toLowerCase()]) {
      return kindMap[autoPrefix[1].toLowerCase()]!;
    }
    return ueId;
  }
  return tag;
}
