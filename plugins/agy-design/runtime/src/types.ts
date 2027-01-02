export type BoardPlatform =
  | 'ios'
  | 'android'
  | 'miniprogram'
  | 'web'
  | 'deck'
  | 'doc'
  | 'motion'
  | 'game'
  | '3d';

export type BoardRenderMode = 'shadow-static' | 'shadow-react' | 'webgl-3d';

export type BoardStatus = 'draft' | 'in-review' | 'approved' | 'implemented' | 'archived';

export type BoardZone = 'canonical' | 'exploration' | 'archive';

export interface CameraState {
  tx: number;
  ty: number;
  z: number;
}

export interface CanvasSection {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

export interface CanvasPage {
  id: string;
  name: string;
  order?: number;
}

export interface BoardSnapshotMeta {
  hash: string;
  w: number;
  h: number;
  format: 'webp' | 'png' | 'jpeg' | 'svg';
}

export interface BoardSnapshotEntry {
  boardId: string;
  hash: string;
  mimeType: string;
  dataUri: string;
  source: 'snapshot' | 'eval-shot' | 'svg-preview';
  width?: number;
  height?: number;
}

export interface CodeRef {
  path: string;
  symbol?: string;
  platform: 'ios' | 'android' | 'web' | 'miniprogram' | 'shared';
  ueId?: string;
  contentSha256?: string;
  verifiedCommit?: string;
  verifiedAt?: string;
}

export interface TicketRef {
  system: 'github' | 'jira' | 'linear' | 'generic';
  id: string;
  kind: 'issue' | 'pr' | 'rfc' | 'epic';
  url?: string;
}

export interface BoardLineage {
  boardId: string;
  uid?: string;
  contentHash: string;
  branchedAt: string;
}

export interface BoardEntry {
  id: string;
  uid?: string;
  label: string;
  file: string;
  platform: BoardPlatform;
  renderMode: BoardRenderMode;
  x: number;
  y: number;
  w: number;
  h: number;
  contentHash: string;
  pageId?: string;
  sectionId?: string;
  frameChrome?: string;
  frameInsets?: { x: number; y: number }; // Hardware around the display, in board units.
  dominantBg?: string;
  snapshot?: BoardSnapshotMeta;
  locked?: boolean;
  hidden?: boolean;
  status?: BoardStatus;
  zone?: BoardZone;
  /** An explicitly paired snapshot, not a live alias of the editable source. */
  themePair?: {
    sourceId: string;
    sourceUid?: string;
    mode: 'light' | 'dark';
    approvedTargets?: Record<string, { id:string; uid:string }>;
    copiedLayers?: Partial<Record<'html'|'css'|'logicJs',string>>;
    sourceLayers?: Partial<Record<'html'|'css'|'logicJs',string>>;
  };
  tags?: string[];
  approvedContentHash?: string;
  approvedBuild?: string;
  approvedAt?: string;
  approvedBy?: string;
  statusNote?: string;
  supersededBy?: string;
  retiredAt?: string;
  branchedFrom?: BoardLineage;
  specVersionHash?: string;
  codeRefs?: CodeRef[];
  ticketRefs?: TicketRef[];
}

export interface BoardMetaSidecar extends BoardEntry {
  schemaVersion: 2;
  uid: string;
  status: BoardStatus;
  updatedAt: string;
}

export type FlowTriggerType =
  | 'tap'
  | 'longPress'
  | 'swipeLeft'
  | 'swipeRight'
  | 'back'
  | 'submit'
  | 'autoDelay';

export type FlowTransitionType =
  | 'push'
  | 'presentSheet'
  | 'modalFade'
  | 'tabSwitch'
  | 'instant';

export interface FlowBranch {
  id: string;
  label: string;
  condition?: string;
  targetBoardId: string;
  transition: FlowTransitionType;
  durationMs?: number;
  style?: 'primary' | 'secondary' | 'error';
}

export interface FlowEdge {
  inferred?: boolean;
  id: string;
  sourceBoardId: string;
  sourceUeId?: string;
  trigger: FlowTriggerType;
  delayMs?: number;
  branches: FlowBranch[];
  bendOffset?: { dx: number; dy: number };
  flowGroupId?: string;
}

export interface CanvasManifest {
  schemaVersion: 1;
  formatVersion?: 1 | 2;
  projectId: string;
  title: string;
  rev: number;
  tokensHash: string;
  tweaksHash: string;
  activePacks: string[];
  defaultCamera: CameraState;
  pages?: CanvasPage[];
  sections: Record<string, CanvasSection>;
  boards: Record<string, BoardEntry>;
  edges: Record<string, FlowEdge>;
}

export interface ProjectManifestV2 {
  formatVersion: 2;
  projectId: string;
  title: string;
  tokensHash: string;
  tweaksHash: string;
  activePacks: string[];
  pages?: CanvasPage[];
  sections: Record<string, CanvasSection>;
}

export interface SessionState {
  schemaVersion: 1;
  rev: number;
  camera: CameraState;
  activeProject?: string;
  updatedAt: string;
}

export interface WorkspaceProjectRef {
  slug: string;
  title: string;
  relDesignDir: string;
  boardCount?: number;
}

export interface WorkspaceIndex {
  schemaVersion: 1;
  activeProject?: string;
  projects: WorkspaceProjectRef[];
}

export type ProjectSource = 'repo' | 'standalone';

export type ProjectManageAction = 'rename' | 'archive' | 'unarchive' | 'delete';

export interface ProjectPreviewBoard {
  id: string;
  label: string;
  platform: BoardPlatform;
  w: number;
  h: number;
  contentHash?: string;
  dominantBg?: string;
  status?: BoardStatus;
}

export interface HubPreviewRequestItem {
  projectRoot: string;
  boardId: string;
}

export interface HubProjectStyleBundle {
  tokensCss: string;
  packCss: string;
  tweaksCss: string;
}

export interface HubBoardPreviewEntry {
  projectRoot: string;
  boardId: string;
  contentHash: string;
  kind: 'image' | 'dom';
  w: number;
  h: number;
  platform: BoardPlatform;
  dominantBg?: string;
  mimeType?: string;
  dataUri?: string;
  source?: 'snapshot' | 'eval-shot' | 'svg-preview';
  html?: string;
  css?: string;
  styleKey?: string;
}

export interface HubBoardPreviewsResult {
  previews: HubBoardPreviewEntry[];
  projectStyles: Record<string, HubProjectStyleBundle>;
  totalBytes: number;
  truncated: boolean;
  remainingItems: HubPreviewRequestItem[];
}

export interface AntigravityProjectEntry {
  workspacePath: string;
  name: string;
  projectId?: string;
  defaultDesignProjectRoot?: string;
  lastSeenAt: string;
}

export interface AntigravityProjectSummary extends AntigravityProjectEntry {
  linkedDesignCount: number;
  hasRepoDesignDir: boolean;
}

export interface ProjectRegistryRecord {
  rootPath: string;
  title?: string;
  source?: ProjectSource;
  archived?: boolean;
  linkedWorkspacePath?: string;
  linkedProjectId?: string;
  updatedAt: string;
}

export interface ProjectRegistryFile {
  schemaVersion: 1 | 2 | 3;
  activeProjectRoot?: string;
  currentAntigravityWorkspace?: string;
  antigravityProjects?: AntigravityProjectEntry[];
  projects: ProjectRegistryRecord[];
}

export interface ProjectSummary {
  slug: string;
  title: string;
  designDir: string;
  rootPath?: string;
  source?: ProjectSource;
  archived?: boolean;
  linkedWorkspacePath?: string;
  linkedProjectName?: string;
  linkedProjectId?: string;
  isProjectDefault?: boolean;
  formatVersion: 1 | 2;
  boardCount: number;
  approvedCount: number;
  inReviewCount?: number;
  draftCount: number;
  platforms: string[];
  activePacks: string[];
  updatedAt?: string;
  previewBoards?: ProjectPreviewBoard[];
  boardLabels?: string[];
}

export interface CrossProjectDraftItem {
  boardId: string;
  label: string;
  platform: BoardPlatform;
  status: BoardStatus;
  w: number;
  h: number;
  contentHash?: string;
  dominantBg?: string;
  updatedAt?: string;
  commentCount: number;
  projectRoot: string;
  projectTitle: string;
  projectSlug: string;
  projectSource: ProjectSource;
}

export interface DraftStatusCounts {
  all: number;
  draft: number;
  'in-review': number;
  approved: number;
  implemented: number;
  archived: number;
}

export interface ListAllDraftsResult {
  totalCount: number;
  statusCounts: DraftStatusCounts;
  drafts: CrossProjectDraftItem[];
}

export type BulkBoardAction = 'approve' | 'archive' | 'delete' | 'move';

export interface BulkBoardTarget {
  projectRoot: string;
  boardId: string;
}

export interface BulkUpdateBoardsResult {
  ok: boolean;
  action: BulkBoardAction;
  updatedCount: number;
  errors: Array<{ projectRoot: string; boardId: string; error: string }>;
}

export interface ElementAnchorFingerprint {
  tag: string;
  role?: string;
  textHash?: string;
  relRect: [number, number, number, number];
}

export interface ElementAnchor {
  boardId: string;
  screenLabel: string;
  ueId: string;
  astPath: string;
  sourceSpan?: [number, number];
  fingerprint: ElementAnchorFingerprint;
}

export interface CommentReply {
  id: string;
  author: 'user' | 'agent';
  text: string;
  createdAt: string;
}

export interface CommentThread {
  id: string;
  anchor: ElementAnchor;
  relX: number;
  relY: number;
  text: string;
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
  replies: CommentReply[];
}

export interface CommentsFile {
  schemaVersion: 1;
  rev: number;
  threads: Record<string, CommentThread>;
}

export type TweakControlType = 'color' | 'range' | 'select' | 'boolean' | 'text';

export interface TweakControl {
  key: string;
  label: string;
  cssVar?: string;
  boardScope?: string;
  type: TweakControlType;
  value: string | number | boolean;
  defaultValue: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: string[];
}

export interface TweaksConfig {
  schemaVersion: 1;
  rev: number;
  controls: TweakControl[];
}

export type ElementInsertKind = 'text' | 'frame' | 'rect' | 'sticky';

export type ApplyOp =
  | { type: 'board.move'; boardId: string; x: number; y: number }
  | { type: 'board.resize'; boardId: string; w: number; h: number }
  | { type: 'board.lock'; boardId: string; locked: boolean }
  | { type: 'board.hide'; boardId: string; hidden: boolean }
  | { type: 'board.delete'; boardId: string }
  | { type: 'edge.upsert'; edge: FlowEdge }
  | { type: 'edge.delete'; edgeId: string }
  | {
      type: 'el.setText';
      boardId: string;
      ueId: string;
      text: string;
      expectedContentHash?: string;
    }
  | {
      type: 'el.setStyle';
      boardId: string;
      ueId: string;
      styles: Record<string, string | null>;
      expectedContentHash?: string;
    }
  | {
      type: 'el.insert';
      boardId: string;
      parentUeId?: string;
      elementKind: ElementInsertKind;
      ueId?: string;
      text?: string;
      styles?: Record<string, string>;
      expectedContentHash?: string;
    }
  | {
      type: 'el.delete';
      boardId: string;
      ueId: string;
      expectedContentHash?: string;
    }
  | {
      type: 'el.toggleLock';
      boardId: string;
      ueId: string;
      locked: boolean;
      expectedContentHash?: string;
    }
  | { type: 'tweak.set'; key: string; value: string | number | boolean }
  | { type: 'token.set'; tokenPath: string; cssVar?: string; value: string }
  | { type: 'comment.upsert'; thread: CommentThread }
  | { type: 'comment.resolve'; threadId: string; resolved: boolean }
  | { type: 'page.upsert'; page: CanvasPage }
  | { type: 'page.delete'; pageId: string }
  | { type: 'packs.set'; activePacks: string[] }
  | { type: 'camera.set'; camera: CameraState };

export interface ApplyOpsResult {
  ok: boolean;
  rev: number;
  appliedCount: number;
  changedBoardIds: string[];
  boardHashes: Record<string, string>;
  tokensHash: string;
  tweaksHash: string;
  insertedUeIds?: string[];
  conflict?: {
    expectedRev?: number;
    actualRev: number;
    reason: string;
  };
}

export type AssetKind = 'icon' | 'image' | 'font' | 'glb' | 'blend' | 'video';
export type AssetOrigin =
  | 'user-upload'
  | 'codebase-import'
  | 'blender-export'
  | 'generated-svg'
  | 'public-domain';
export type AssetStorageTier = 'git' | 'lfs-recommended' | 'external-ref';

export interface AssetRecord {
  assetId: string;
  kind: AssetKind;
  relPath: string;
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  label: string;
  storageTier: AssetStorageTier;
  tags?: string[];
  dimensions?: { w: number; h: number };
  fontMeta?: { family: string; weightRange: string; style: 'normal' | 'italic' };
  threeMeta?: {
    triangles?: number;
    dracoCompressed: false;
    sourceBlendAssetId?: string;
  };
  origin: AssetOrigin;
  license?: string;
  pinned?: boolean;
  createdAt: string;
}

export interface AssetManifest {
  schemaVersion: 1;
  assets: Record<string, AssetRecord>;
}

export interface ComponentMeta {
  styleScope?: 'global' | 'consumers';
  name: string;
  file: string;
  version: number;
  contentHash: string;
  codeRef?: string;
  props: string[];
  slots: string[];
  updatedAt: string;
}

export interface ReleaseManifest {
  schemaVersion: 1;
  tag: string;
  createdAt: string;
  note?: string;
  pinned: boolean;
  boardIds: string[];
  sourceHashes: {
    boards: Record<string, string>;
    tokensHash: string;
    tweaksHash: string;
    flowsHash?: string;
    packsHash?: string;
    assets?: Record<string, string>;
  };
  artifacts?: Array<{ format: string; relPath: string; sha256?: string }>;
}

export interface PrivacyFinding {
  severity: 'block' | 'warn';
  ruleId: string;
  file: string;
  snippet: string;
}

export interface StructuralDiffEntry {
  ueId: string;
  kind: 'added' | 'removed' | 'changed';
  tagBefore?: string;
  tagAfter?: string;
  textBefore?: string;
  textAfter?: string;
  styleBefore?: string;
  styleAfter?: string;
}

export interface DiffPairResult {
  mode: 'git' | 'boards' | 'live';
  boardId: string;
  before: {
    label: string;
    contentHash?: string;
    html?: string;
    css?: string;
    imageDataUri?: string;
  };
  after: {
    label: string;
    contentHash?: string;
    html?: string;
    css?: string;
    imageDataUri?: string;
  };
  structuralDiff: StructuralDiffEntry[];
  summary: {
    added: number;
    removed: number;
    changed: number;
  };
}

export interface PackManifest {
  id: string;
  name?: string;
  kind: 'platform' | 'aesthetic';
  era?: string;
  version?: string;
  extends?: string;
  description?: string;
  platforms?: string[];
  [key: string]: unknown;
}

export interface PackRule {
  id: string;
  severity: 'P0' | 'P1' | 'P2';
  category?: string;
  message: string;
  fixHint?: string;
  selector?: string;
  check?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AvailablePackSummary {
  id: string;
  scenes?: string[];
  practices?: string[];
  kind: 'platform' | 'aesthetic';
  era?: string;
  extends?: string;
  source: 'builtin' | 'user' | 'workspace';
}

export interface ResolvedPackEntry {
  id: string;
  kind: 'platform' | 'aesthetic';
  era?: string;
  meta: Record<string, unknown>;
}

export interface ResolvedPacksResult {
  packs: ResolvedPackEntry[];
  mergedTokensCss: string;
  mergedRules: Array<Record<string, unknown>>;
  mergedGuidance: string;
  warnings: string[];
}

export interface CompileDiagnostic {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
}

export interface UeIdNodeSummary {
  ueId: string;
  tag: string;
  astPath: string;
  label?: string;
}

export interface CompiledBoardArtifact {
  boardId: string;
  contentHash: string;
  compilerVersion: string;
  renderMode: BoardRenderMode;
  html: string;
  css: string;
  js: string;
  sceneJson?: Record<string, unknown>;
  ueIdIndex: UeIdNodeSummary[];
  ueIds: string[];
  referencedParts?: string[];
  externalAssets: Array<{ assetId: string; relPath: string; sizeBytes: number; mimeType: string }>;
  diagnostics: CompileDiagnostic[];
  warnings: string[];
}

export interface AssetChunkResult {
  assetId: string;
  relPath: string;
  offset: number;
  length: number;
  totalBytes: number;
  mimeType: string;
  base64Chunk: string;
  sha256: string;
  done: boolean;
}

export interface NegativeSpaceBudget {
  editorial?: number;
  mobile?: number;
  saasBento?: number;
  proTelemetry?: number;
}

export interface CjkMixedRules {
  latinFirstFontStack?: boolean;
  minBodyLineHeight?: number;
  maxSmallTextWeightPx14?: number;
  maxProseMeasureEm?: number;
}

export interface TableNumericRules {
  align?: 'right' | 'left';
  tabularNums?: boolean;
  rowHeightPx?: {
    compact?: number;
    default?: number;
    rich?: number;
  };
}

export interface LayoutAndTypographyGuardrails {
  maxDistinctFontSizes?: number;
  maxFontFamilies?: number;
  maxFocalHeroesPerViewport?: number;
  maxPrimarySolidCtasPerViewport?: number;
  maxBadgesPerCard?: number;
  maxBadgesPerListRow?: number;
  maxNestedBorderedCards?: number;
  maxDataPointsPerListRow?: number;
  minSectionToItemGapRatio?: number;
  forbidGridAutoFlowDense?: boolean;
  minNegativeSpacePct?: NegativeSpaceBudget;
  cjkMixedRules?: CjkMixedRules;
  tableNumericRules?: TableNumericRules;
  dynamicTypeScaleResilience?: number;
}

export interface EditorialOpenTableRules {
  forbidHeaderBg?: boolean;
  forbidVerticalBorders?: boolean;
  forbidLastRowBottomBorder?: boolean;
  requireVerticalAlignTop?: boolean;
  flushLeftWithProse?: boolean;
  minColumnGutterPx?: number;
}

export interface TableGuardrails {
  headerMatchesCellAlignment?: boolean;
  rightAlignNumericColumns?: boolean;
  requireTabularNums?: boolean;
  forbidVerticalCageWithZebra?: boolean;
  requireOpaqueStickySurfaces?: boolean;
  requireSeparateBorderCollapse?: boolean;
  maxDesktopVisibleColumns?: number;
  maxMobileStickyColPct?: number;
  minTouchTargetPx?: number;
  forbidHoverOnlyCriticalActionsOnTouch?: boolean;
  densityRowHeightsPx?: {
    compact?: [number, number];
    default?: [number, number];
    comfortable?: [number, number];
  };
  requireEmptyOrFilterResetAction?: boolean;
  editorialOpenTableRules?: EditorialOpenTableRules;
}

export interface DoctorToolCheck {
  available: boolean;
  path: string | null;
  version: string | null;
  notes?: string;
}

export interface DoctorReport {
  ok: boolean;
  platform: string;
  arch: string;
  node: {
    version: string;
    supported: boolean;
    stripTypeScriptTypes: boolean;
  };
  chromium: DoctorToolCheck;
  blender: DoctorToolCheck;
  ffmpeg: DoctorToolCheck;
  capabilities: {
    localCanvas: boolean;
    staticEval: boolean;
    cdpEvalAndExport: boolean;
    editablePptx: 'full-cdp' | 'html-fallback';
    vectorPdf: boolean;
    threeJs3d: boolean;
    webgl2Preview: 'requires-draw-check' | 'html-only';
    blender3d: boolean;
    videoEncode: boolean;
  };
  recommendations: string[];
}

export type ExportFormat =
  | 'pptx-editable'
  | 'pptx-screenshots'
  | 'pdf'
  | 'standalone-html'
  | 'review-bundle'
  | 'handoff'
  | 'figma-svg'
  | 'figma-ir'
  | 'claude-design'
  | 'claude-bundle'
  | 'claude-canvas-html'
  | 'claude-design-system';

export type ClaudeImportMode = 'auto' | 'html' | 'bundle' | 'images';

export interface ClaudeImportOptions {
  sourcePath: string;
  mode?: ClaudeImportMode;
  sectionTitle?: string;
  pageId?: string;
  pageName?: string;
  preservePages?: boolean;
  extractTokens?: boolean;
  extractTweaks?: boolean;
  importStickyNotes?: boolean;
  preserveApproved?: boolean;
  overwriteModifiedDrafts?: boolean;
  dryRun?: boolean;
  fetchRemoteAssets?: boolean;
}

export interface ClaudeImportBoardResult {
  sourceKey: string;
  boardId: string;
  label: string;
  action: 'created' | 'updated' | 'branched' | 'skipped';
  branchedFromId?: string;
  pageId?: string;
  pageName?: string;
  platform: BoardPlatform;
  w: number;
  h: number;
  x: number;
  y: number;
  isVisualReference: boolean;
  warnings: string[];
}

export interface ClaudeImportReport {
  links?: {mapped:number;unresolved:number;unsupportedScripts:number};
  ok: boolean;
  dryRun: boolean;
  detectedMode: 'html' | 'bundle' | 'images';
  rev: number;
  boards: ClaudeImportBoardResult[];
  pagesSynced: CanvasPage[];
  sectionsCreated: string[];
  tokensExtracted: number;
  tweaksExtracted: number;
  commentsImported: number;
  assetsIngested: number;
  assetsDeduplicated: number;
  remotePlaceholdersInserted: number;
  diagnostics: CompileDiagnostic[];
  warnings: string[];
}

export interface ClaudeSyncLedgerEntry {
  syncId: string;
  boardId: string;
  sha256: string;
  exportedAt?: string;
  importedAt?: string;
  format?: string;
  sourceKey?: string;
  lastImportedContentHash?: string;
}
