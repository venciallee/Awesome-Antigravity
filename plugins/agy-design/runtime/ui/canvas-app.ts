/**
 * Compatibility barrel for AGY Design Studio Canvas UI (`runtime/ui/canvas-app.ts`).
 *
 * Preserves 100% of legacy exports for tests and build entrypoints while
 * delegating all orchestration to the thin composition root (`./canvas.ts`),
 * rendering engine (`./engine/*`), and pure UE modules (`./ue/*`).
 */

export { AntigravityCanvasApp } from './canvas.ts';

export type {
  BoardManifestItem,
  CanvasManifestPayload,
  CommentThreadRecord,
  ElementAnchorRecord,
  LayerKind,
  LayerNodeSummary,
  TweakControlSpec,
} from './engine/types.ts';

export {
  buildMentionedElementContextBlock,
  fnv1aHash32,
  formatOverrideCssBlock,
  formatTweaksCssBlock,
  normalizeServerDiffPair,
  normalizeServerProjectSummary,
  normalizeServerStructuralDiff,
  toServerApplyOp,
} from './engine/protocol-adapters.ts';

export type { EmptyArtboardPreset } from './ue/presets.ts';

export {
  detectPreferredTheme,
  EMPTY_ARTBOARD_PRESETS,
  getThemeToggleIcon,
} from './ue/presets.ts';
