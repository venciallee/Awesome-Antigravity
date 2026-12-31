/**
 * Projects & Drafts Hub Controller (`runtime/ui/ue/projects-hub-controller.ts`).
 *
 * Owns `#projects-hub-overlay`:
 * - Sticky Studio header with recessed sliding-pill segmented switcher (`Projects` / `Drafts`, 200ms spring thumb),
 *   live search (`⌘K`), Dark/Light theme toggle, and monochrome `+ New Project` CTA.
 * - Projects View: `Active in Chat` spotlight bar (`Start Chat` + `Open Canvas →`), source filter chips,
 *   3-col responsive Project Cards with crisp dark/light miniature phone/web/slide thumbnails and per-card `⋯` menu.
 * - All Drafts View: status tabs (`All`, `Draft`, `In Review`, `Approved`), Project/Platform/Sort filters,
 *   4-col responsive multi-select Draft Cards, and floating Liquid Glass Bulk Action Dock.
 * - macOS Spring Modals (`+ New Project`, `Rename Project`, `Move Drafts`, `Delete Confirm`) — zero `window.prompt`/`confirm`.
 *
 * Zero external CDN, zero browser storage, zero dynamic eval.
 */

import { copyTextToClipboard, escapeHtml, escapeHtmlAttr, formatPlatformLabel } from './dom-utils.ts';
import { CSS_CASCADE_LAYER_ORDER } from '../engine/constants.ts';
import { resolveBoardSurfaceMode } from '../engine/board-mounter.ts';
import { cgMode, cgModes, type CgMode, type AskMode, type OpenDesignPrompt } from './design-mode.ts';

export type HubTab = 'projects' | 'drafts';
export type HubSourceFilter = 'all' | 'linked' | 'unlinked' | 'repo' | 'standalone' | 'archived';
export type HubProjectSortMode = 'updated' | 'name' | 'boards';
export type HubProjectViewMode = 'grid' | 'list';
export type HubDraftStatusFilter = 'all' | 'draft' | 'in-review' | 'approved';
export type HubDraftSortMode = 'updated' | 'name' | 'project';

export interface HubAntigravityProjectItem {
  workspacePath: string;
  name: string;
  projectId?: string;
  defaultDesignProjectRoot?: string;
  linkedDesignCount: number;
  hasRepoDesignDir?: boolean;
  lastSeenAt?: string;
}

export interface HubPreviewBoard {
  id: string;
  label: string;
  platform: string;
  w: number;
  h: number;
  contentHash?: string;
  dominantBg?: string;
  status?: string;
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
  platform: string;
  dominantBg?: string;
  mimeType?: string;
  dataUri?: string;
  source?: 'snapshot' | 'eval-shot' | 'svg-preview';
  html?: string;
  css?: string;
  styleKey?: string;
}

export interface HubBoardPreviewsPayload {
  previews: HubBoardPreviewEntry[];
  projectStyles: Record<string, HubProjectStyleBundle>;
  truncated?: boolean;
  remainingItems?: Array<{ projectRoot: string; boardId: string }>;
}

export interface HubProjectItem {
  slug: string;
  title: string;
  rootPath: string;
  source: 'repo' | 'standalone';
  archived?: boolean;
  linkedWorkspacePath?: string;
  linkedProjectName?: string;
  linkedProjectId?: string;
  isProjectDefault?: boolean;
  boardCount: number;
  draftCount: number;
  inReviewCount: number;
  approvedCount: number;
  platforms: string[];
  updatedAt?: string;
  previewBoards: HubPreviewBoard[];
  boardLabels?: string[];
}

export interface HubDraftItem {
  boardId: string;
  label: string;
  platform: string;
  status: string;
  w: number;
  h: number;
  contentHash?: string;
  dominantBg?: string;
  updatedAt?: string;
  commentCount: number;
  projectRoot: string;
  projectTitle: string;
  projectSlug: string;
  projectSource: 'repo' | 'standalone';
}

export interface HubDraftsPayload {
  totalCount: number;
  statusCounts: {
    all: number;
    draft: number;
    'in-review': number;
    approved: number;
    archived: number;
  };
  drafts: HubDraftItem[];
}

export interface HubStartChatResult {
  status: 'started-new' | 'sent-current' | 'fallback';
  prompt: string;
  copied?: boolean;
  conversationId?: string | null;
  reason?: string;
}

export interface ProjectsHubHost {
  getSurfaceMode: () => 'light' | 'dark';
  getCurrentWorkspaceRoot: () => string | undefined;
  isLiveChat: () => boolean;
  onToggleTheme: () => void;
  onCloseHub: () => void;
  onRefreshProjects: (includeArchived: boolean) => Promise<{
    activeProjectRoot?: string;
    projects: HubProjectItem[];
    antigravityProjects?: HubAntigravityProjectItem[];
    currentAntigravityWorkspace?: string;
  }>;
  onRefreshDrafts: (filters: {
    status?: string;
    platform?: string;
    projectRoot?: string;
    query?: string;
  }) => Promise<HubDraftsPayload>;
  onOpenProjectCanvas: (project: HubProjectItem, focusBoardId?: string) => Promise<void>;
  onBindProjectToChat: (project: HubProjectItem) => Promise<void>;
  onStartChatForProject: (project: HubProjectItem) => Promise<HubStartChatResult | void>;
  onOpenDesign: OpenDesignPrompt;
  onCreateProject: (params: {
    name: string;
    storage: 'standalone' | 'repo';
    platform?: string;
    linkedWorkspacePath?: string;
    setAsDefault?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onLinkProject?: (params: {
    action: 'link' | 'unlink' | 'set-default';
    designProjectRoot: string;
    workspacePath?: string;
    setAsDefault?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  onManageProject: (params: {
    workspaceRoot: string;
    action: 'rename' | 'archive' | 'unarchive' | 'delete';
    title?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onBulkUpdateBoards: (params: {
    action: 'approve' | 'archive' | 'delete' | 'move';
    items: Array<{ projectRoot: string; boardId: string }>;
    targetProjectRoot?: string;
  }) => Promise<{ ok: boolean; updatedCount?: number; errors?: string[] }>;
  onFetchHubPreviews?: (params: {
    items: Array<{ projectRoot: string; boardId: string }>;
    knownStyleKeys: string[];
  }) => Promise<HubBoardPreviewsPayload>;
  onShowToast: (msg: string, durationMs?: number) => void;
}

type ActiveModalState =
  | null
  | {
      kind: 'new-project';
      name: string;
      storage: 'standalone' | 'repo';
      linkedWorkspacePath: string;
      platform: string;
      intent: AskMode;
      busy?: boolean;
    }
  | {
      kind: 'link-project';
      project: HubProjectItem;
      workspacePath: string;
      customPath: string;
      setAsDefault: boolean;
      busy?: boolean;
    }
  | { kind: 'rename-project'; project: HubProjectItem; title: string; busy?: boolean }
  | { kind: 'delete-project'; project: HubProjectItem; busy?: boolean }
  | { kind: 'delete-projects'; projects: HubProjectItem[]; busy?: boolean }
  | { kind: 'move-drafts'; items: HubDraftItem[]; targetProjectRoot: string; busy?: boolean }
  | { kind: 'delete-drafts'; items: HubDraftItem[]; busy?: boolean }
  | { kind: 'start-chat-fallback'; project: HubProjectItem; prompt: string; copied: boolean; reason?: string };

const HUB_PREVIEW_CACHE_LIMIT = 140;
const HUB_STYLE_CACHE_LIMIT = 60;
const HUB_PREVIEW_BATCH_SIZE = 6;
const HUB_PREVIEW_MAX_IN_FLIGHT = 2;
const HUB_DEVICE_FRAME_SELECTOR = 'ag-miniprogram-frame, ag-ios-frame, ag-android-frame, ag-window-frame';
const HUB_PREVIEW_BASE_CSS =
  `${CSS_CASCADE_LAYER_ORDER}\n` +
  `:host { display: block; width: 100%; height: 100%; overflow: hidden; container-type: inline-size; position: relative; pointer-events: none; user-select: none; }\n` +
  `*, *::before, *::after { animation-play-state: paused !important; transition: none !important; }\n` +
  `::-webkit-scrollbar { display: none; }`;

function createHubStyleSheet(css: string): CSSStyleSheet | null {
  try {
    if (typeof CSSStyleSheet === 'function') {
      const sheet = new CSSStyleSheet();
      if (typeof sheet.replaceSync === 'function') {
        sheet.replaceSync(css);
        return sheet;
      }
    }
  } catch {
    // Constructable stylesheets unavailable
  }
  return null;
}

function previewItemKey(projectRoot: string, boardId: string): string {
  return `${projectRoot}::${boardId}`;
}

function isLightHexOrRgb(bg?: string): boolean {
  if (!bg) return false;
  const trimmed = bg.trim().toLowerCase();
  if (trimmed === '#fff' || trimmed === '#ffffff' || trimmed === 'white') {
    return true;
  }
  const hex6 = /^#([0-9a-f]{6})$/.exec(trimmed);
  if (hex6?.[1]) {
    const r = parseInt(hex6[1].slice(0, 2), 16);
    const g = parseInt(hex6[1].slice(2, 4), 16);
    const b = parseInt(hex6[1].slice(4, 6), 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 175;
  }
  const hex3 = /^#([0-9a-f]{3})$/.exec(trimmed);
  if (hex3?.[1]) {
    const r = parseInt(hex3[1][0]! + hex3[1][0]!, 16);
    const g = parseInt(hex3[1][1]! + hex3[1][1]!, 16);
    const b = parseInt(hex3[1][2]! + hex3[1][2]!, 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 175;
  }
  const rgb = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(trimmed);
  if (rgb) {
    return 0.2126 * Number(rgb[1]) + 0.7152 * Number(rgb[2]) + 0.0722 * Number(rgb[3]) > 175;
  }
  return false;
}

function isPhoneGeometry(platform: string, w: number, h: number): boolean {
  const p = (platform || '').toLowerCase();
  if (p === 'ios' || p === 'android' || p === 'miniprogram') return true;
  return h > 0 && w > 0 && h > w * 1.28;
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Just now';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'Recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

function formatRepoBasename(fullPath: string): string {
  const clean = (fullPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = clean.split('/').filter(Boolean);
  return parts[parts.length - 1] || clean || 'Repository';
}

function formatProjectPlatforms(platforms: readonly string[], fallbackPlatform?: string): string {
  const list = platforms.length > 0 ? platforms : fallbackPlatform ? [fallbackPlatform] : [];
  if (list.length === 0) return 'Canvas';
  const hasNonDoc = list.some((p) => p.toLowerCase() !== 'doc');
  return list
    .slice(0, 2)
    .map((p) => {
      if (hasNonDoc && p.toLowerCase() === 'doc') return 'Spec';
      return formatPlatformLabel(p, false);
    })
    .join(' · ');
}

function normalizeDraftStatus(raw?: string): 'draft' | 'in-review' | 'approved' | 'archived' {
  const s = (raw || 'draft').toLowerCase();
  if (s === 'in-review' || s === 'review') return 'in-review';
  if (s === 'approved' || s === 'implemented') return 'approved';
  if (s === 'archived') return 'archived';
  return 'draft';
}

function formatStatusLabel(status: string): string {
  const s = normalizeDraftStatus(status);
  if (s === 'in-review') return 'In Review';
  if (s === 'approved') return 'Approved';
  if (s === 'archived') return 'Archived';
  return 'Draft';
}

function draftKey(item: { projectRoot: string; boardId: string }): string {
  return `${item.projectRoot}::${item.boardId}`;
}

export function normalizeHubProject(raw: Record<string, unknown>): HubProjectItem {
  const slug = String(raw.slug ?? raw.id ?? 'default');
  const title = String(raw.title ?? raw.slug ?? 'Workspace');
  const rawDesignDir = typeof raw.designDir === 'string' ? raw.designDir : '';
  const derivedRoot = rawDesignDir.replace(/[/\\]\.design[/\\]?$/, '') || rawDesignDir || '.';
  const rootPath = typeof raw.rootPath === 'string' && raw.rootPath ? raw.rootPath : derivedRoot;
  const source: 'repo' | 'standalone' = raw.source === 'repo' ? 'repo' : 'standalone';
  const sc = (raw.statusCounts && typeof raw.statusCounts === 'object'
    ? (raw.statusCounts as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const boardCount = typeof raw.boardCount === 'number' ? raw.boardCount : 0;
  const draftCount =
    typeof raw.draftCount === 'number'
      ? raw.draftCount
      : typeof sc.draft === 'number'
        ? sc.draft
        : 0;
  const inReviewCount =
    typeof raw.inReviewCount === 'number'
      ? raw.inReviewCount
      : typeof sc['in-review'] === 'number'
        ? sc['in-review']
        : 0;
  const approvedCount =
    typeof raw.approvedCount === 'number'
      ? raw.approvedCount
      : typeof sc.approved === 'number'
        ? sc.approved
        : 0;
  const platforms = Array.isArray(raw.platforms)
    ? raw.platforms.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  const previewBoards: HubPreviewBoard[] = Array.isArray(raw.previewBoards)
    ? raw.previewBoards
        .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
        .map((b) => ({
          id: String(b.id ?? ''),
          label: String(b.label ?? b.id ?? ''),
          platform: String(b.platform ?? 'web'),
          w: typeof b.w === 'number' ? b.w : 1280,
          h: typeof b.h === 'number' ? b.h : 800,
          contentHash: typeof b.contentHash === 'string' ? b.contentHash : undefined,
          dominantBg: typeof b.dominantBg === 'string' ? b.dominantBg : undefined,
          status: typeof b.status === 'string' ? b.status : undefined,
        }))
    : [];
  const linkedWorkspacePath =
    typeof raw.linkedWorkspacePath === 'string' && raw.linkedWorkspacePath.trim()
      ? raw.linkedWorkspacePath.trim()
      : undefined;
  const linkedProjectName =
    typeof raw.linkedProjectName === 'string' && raw.linkedProjectName.trim()
      ? raw.linkedProjectName.trim()
      : undefined;
  const linkedProjectId =
    typeof raw.linkedProjectId === 'string' && raw.linkedProjectId.trim()
      ? raw.linkedProjectId.trim()
      : undefined;
  const boardLabels = Array.isArray(raw.boardLabels)
    ? raw.boardLabels.filter((l): l is string => typeof l === 'string' && l.length > 0)
    : undefined;
  return {
    slug,
    title,
    rootPath,
    source,
    archived: Boolean(raw.archived),
    ...(linkedWorkspacePath ? { linkedWorkspacePath } : {}),
    ...(linkedProjectName ? { linkedProjectName } : {}),
    ...(linkedProjectId ? { linkedProjectId } : {}),
    ...(raw.isProjectDefault === true ? { isProjectDefault: true } : {}),
    boardCount,
    draftCount,
    inReviewCount,
    approvedCount,
    platforms,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
    previewBoards,
    ...(boardLabels && boardLabels.length > 0 ? { boardLabels } : {}),
  };
}

const HUB_POLL_INTERVAL_MS = 8000;
const HUB_STALE_REFRESH_COOLDOWN_MS = 1500;

function computeProjectsSnapshotDigest(
  projects: readonly HubProjectItem[],
  activeProjectRoot?: string,
  currentAntigravityWorkspace?: string,
): string {
  return `${activeProjectRoot ?? ''}::${currentAntigravityWorkspace ?? ''}||${projects
    .map(
      (p) =>
        `${p.rootPath}|${p.title}|${p.source}|${p.archived ? 1 : 0}|${p.boardCount}|${p.draftCount}|${p.inReviewCount}|${p.approvedCount}|${p.updatedAt ?? ''}|${p.linkedWorkspacePath ?? ''}|${p.previewBoards
          .map((b) => `${b.id}:${b.contentHash ?? ''}:${b.status}`)
          .join(',')}`,
    )
    .join(';')}`;
}

export class ProjectsHubController {
  private readonly root: HTMLElement;
  private readonly host: ProjectsHubHost;
  private readonly ac = new AbortController();

  private openState = false;
  private activeTab: HubTab = 'projects';
  private sourceFilter: HubSourceFilter = 'all';
  private agProjectFilter = 'all';
  private projectPlatformFilter = 'all';
  private projectSort: HubProjectSortMode = 'updated';
  private projectViewMode: HubProjectViewMode = 'grid';
  private draftStatusFilter: HubDraftStatusFilter = 'all';
  private draftProjectFilter = 'all';
  private draftPlatformFilter = 'all';
  private draftSort: HubDraftSortMode = 'updated';
  private searchQuery = '';

  private activeProjectRoot: string | undefined;
  private currentAntigravityWorkspace: string | undefined;
  private antigravityProjects: HubAntigravityProjectItem[] = [];
  private projects: HubProjectItem[] = [];
  private draftsPayload: HubDraftsPayload = {
    totalCount: 0,
    statusCounts: { all: 0, draft: 0, 'in-review': 0, approved: 0, archived: 0 },
    drafts: [],
  };
  private readonly selectedProjectRoots = new Set<string>();
  private readonly selectedDraftKeys = new Set<string>();
  private openCardMenuRoot: string | null = null;
  private modal: ActiveModalState = null;
  private startingChatRoot: string | null = null;
  private loadingProjects = false;
  private hasLoadedProjects = false;
  private loadingDrafts = false;
  private hasLoadedDrafts = false;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshInFlight: Promise<void> | null = null;
  private lastRefreshAt = 0;
  private projectsSnapshotDigest = '';
  private hubPollTimer: ReturnType<typeof setInterval> | null = null;

  // Real UI cover preview state (bounded LRU caches + IntersectionObserver lazy batching)
  private readonly previewCache = new Map<string, HubBoardPreviewEntry>();
  private readonly projectStyleCache = new Map<string, HubProjectStyleBundle>();
  private readonly projectSheetCache = new Map<
    string,
    { tokens: CSSStyleSheet; pack: CSSStyleSheet; tweaks: CSSStyleSheet } | null
  >();
  private readonly previewBaseSheet: CSSStyleSheet | null = createHubStyleSheet(HUB_PREVIEW_BASE_CSS);
  private readonly pendingPreviewItems = new Map<string, { projectRoot: string; boardId: string }>();
  private readonly inFlightPreviewKeys = new Set<string>();
  private readonly failedPreviewKeys = new Set<string>();
  private previewFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private previewInFlightBatches = 0;
  private previewObserver: IntersectionObserver | null = null;
  private previewResizeObserver: ResizeObserver | null = null;
  private previewRenderEpoch = 0;

  constructor(root: HTMLElement, host: ProjectsHubHost) {
    this.root = root;
    this.host = host;
    this.buildShellDom();
    this.bindEvents();
  }

  public dispose(): void {
    this.ac.abort();
    this.stopHubPoller();
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.teardownPreviewObservers();
    if (this.previewFlushTimer) {
      clearTimeout(this.previewFlushTimer);
      this.previewFlushTimer = null;
    }
    this.pendingPreviewItems.clear();
    this.inFlightPreviewKeys.clear();
    this.failedPreviewKeys.clear();
    this.previewCache.clear();
    this.projectStyleCache.clear();
    this.projectSheetCache.clear();
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public getProjects(): readonly HubProjectItem[] {
    return this.projects;
  }

  public getActiveProjectRoot(): string | undefined {
    return this.activeProjectRoot ?? this.host.getCurrentWorkspaceRoot();
  }

  public setProjectsSnapshot(projects: HubProjectItem[], activeProjectRoot?: string): void {
    this.projects = projects;
    this.hasLoadedProjects = true;
    this.loadingProjects = false;
    if (activeProjectRoot) this.activeProjectRoot = activeProjectRoot;
    this.projectsSnapshotDigest = computeProjectsSnapshotDigest(
      this.projects,
      this.activeProjectRoot,
      this.currentAntigravityWorkspace,
    );
    this.syncHeaderCounts();
    if (this.openState && this.activeTab === 'projects') {
      this.renderBody();
    }
  }

  private startHubPoller(): void {
    if (this.hubPollTimer) return;
    this.hubPollTimer = setInterval(() => {
      if (!this.openState || this.modal !== null) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void this.refreshIfStale(HUB_POLL_INTERVAL_MS - 1000);
    }, HUB_POLL_INTERVAL_MS);
  }

  private stopHubPoller(): void {
    if (this.hubPollTimer) {
      clearInterval(this.hubPollTimer);
      this.hubPollTimer = null;
    }
  }

  public refreshIfStale(minIntervalMs = HUB_STALE_REFRESH_COOLDOWN_MS): Promise<void> {
    if (!this.openState) return Promise.resolve();
    if (this.refreshInFlight) return this.refreshInFlight;
    if (Date.now() - this.lastRefreshAt < minIntervalMs) return Promise.resolve();
    return this.refreshData({ silent: true });
  }

  public syncThemeButton(): void {
    const btn = this.root.querySelector<HTMLButtonElement>('#hub-btn-theme');
    if (!btn) return;
    const isDark = this.host.getSurfaceMode() === 'dark';
    btn.title = isDark ? 'Switch to Light Theme' : 'Switch to Dark Theme';
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = isDark
      ? `<svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="3.6" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-width="1.45"/><path d="M10 2.75v1.8M10 15.45v1.8M2.75 10h1.8M15.45 10h1.8M4.88 4.88l1.27 1.27M13.85 13.85l1.27 1.27M15.12 4.88l-1.27 1.27M6.15 13.85l-1.27 1.27" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`
      : `<svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M15.8 12.2A6.5 6.5 0 0 1 7.8 4.2a6.5 6.5 0 1 0 8 8Z" fill="currentColor" fill-opacity="0.15" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"/></svg>`;
  }

  public async open(tab: HubTab = 'projects'): Promise<void> {
    this.openState = true;
    this.activeTab = tab;
    this.openCardMenuRoot = null;
    if (!this.hasLoadedProjects && this.projects.length === 0) {
      this.loadingProjects = true;
    }
    if (tab === 'drafts' && !this.hasLoadedDrafts && this.draftsPayload.drafts.length === 0) {
      this.loadingDrafts = true;
    }
    this.root.dataset.open = 'true';
    this.root.dataset.tab = tab;
    this.syncThemeButton();
    this.syncTabButtons();
    this.renderBody();
    requestAnimationFrame(() => this.updateSegmentedThumb());
    this.startHubPoller();

    await this.refreshData();
  }

  public openNewProjectModal(mode?: CgMode): void {
    if (!this.openState) {
      this.openState = true;
      this.root.dataset.open = 'true';
      this.root.dataset.tab = this.activeTab;
      this.syncThemeButton();
      this.syncTabButtons();
      this.renderBody();
      requestAnimationFrame(() => this.updateSegmentedThumb());
      this.startHubPoller();
      void this.refreshData();
    }
    this.modal = {
      kind: 'new-project',
      intent: { banana: false, mode },
      name: '',
      storage: 'standalone',
      linkedWorkspacePath: this.currentAntigravityWorkspace ?? '',
      platform: '',
    };
    this.renderModal();
  }

  public close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.stopHubPoller();
    this.openCardMenuRoot = null;
    this.modal = null;
    this.previewRenderEpoch += 1;
    this.teardownPreviewObservers();
    this.pendingPreviewItems.clear();
    this.root.dataset.open = 'false';
    this.renderModal();
    this.host.onCloseHub();
  }

  public handleEscape(): boolean {
    if (!this.openState) return false;
    if (this.modal) {
      this.modal = null;
      this.renderModal();
      return true;
    }
    if (this.openCardMenuRoot) {
      this.openCardMenuRoot = null;
      this.renderBody();
      return true;
    }
    if (this.activeTab === 'projects' && this.selectedProjectRoots.size > 0) {
      this.selectedProjectRoots.clear();
      this.renderBody();
      return true;
    }
    if (this.activeTab === 'drafts' && this.selectedDraftKeys.size > 0) {
      this.selectedDraftKeys.clear();
      this.renderBody();
      return true;
    }
    this.close();
    return true;
  }

  public async refreshData(opts?: { silent?: boolean }): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const silent = opts?.silent === true;
    const run = async (): Promise<void> => {
      const refreshBtn = this.root.querySelector<HTMLButtonElement>('#hub-btn-refresh');
      if (!silent) {
        this.failedPreviewKeys.clear();
        if (refreshBtn) refreshBtn.dataset.loading = 'true';
      }
      if (!this.hasLoadedProjects && this.projects.length === 0) {
        this.loadingProjects = true;
        if (this.openState && this.activeTab === 'projects') this.renderBody();
      }
      let projectsChanged = false;
      try {
        const projRes = await this.host.onRefreshProjects(true);
        const nextActiveRoot = projRes.activeProjectRoot || this.activeProjectRoot;
        const nextAgWs =
          projRes.currentAntigravityWorkspace !== undefined
            ? projRes.currentAntigravityWorkspace
            : this.currentAntigravityWorkspace;
        const nextDigest = computeProjectsSnapshotDigest(projRes.projects, nextActiveRoot, nextAgWs);
        projectsChanged = nextDigest !== this.projectsSnapshotDigest;
        this.projects = projRes.projects;
        if (projRes.activeProjectRoot) this.activeProjectRoot = projRes.activeProjectRoot;
        if (Array.isArray(projRes.antigravityProjects)) {
          this.antigravityProjects = projRes.antigravityProjects;
        }
        if (projRes.currentAntigravityWorkspace !== undefined) {
          this.currentAntigravityWorkspace = projRes.currentAntigravityWorkspace;
        }
        this.projectsSnapshotDigest = nextDigest;
        this.lastRefreshAt = Date.now();
        const validRoots = new Set(this.projects.map((p) => p.rootPath));
        for (const r of Array.from(this.selectedProjectRoots)) {
          if (!validRoots.has(r)) this.selectedProjectRoots.delete(r);
        }
        if (this.openCardMenuRoot && !validRoots.has(this.openCardMenuRoot)) {
          this.openCardMenuRoot = null;
        }
      } catch {
        // Keep last known project list on transient error
      } finally {
        this.hasLoadedProjects = true;
        this.loadingProjects = false;
      }

      this.syncHeaderCounts();
      if (this.openState && this.activeTab === 'projects' && (!silent || projectsChanged)) {
        this.renderBody();
        requestAnimationFrame(() => this.updateSegmentedThumb());
      }

      const shouldRefreshDrafts =
        !silent || this.activeTab === 'drafts' || projectsChanged || !this.hasLoadedDrafts;
      if (shouldRefreshDrafts) {
        await this.refreshDraftsOnly();
        this.syncHeaderCounts();
        if (this.openState && (!silent || this.activeTab === 'drafts' || projectsChanged)) {
          this.renderBody();
          requestAnimationFrame(() => this.updateSegmentedThumb());
        }
      }
      if (refreshBtn) delete refreshBtn.dataset.loading;
    };

    const p = run().finally(() => {
      if (this.refreshInFlight === p) this.refreshInFlight = null;
    });
    this.refreshInFlight = p;
    return p;
  }

  private async refreshDraftsOnly(): Promise<void> {
    this.loadingDrafts = true;
    try {
      const res = await this.host.onRefreshDrafts({
        ...(this.draftStatusFilter !== 'all' ? { status: this.draftStatusFilter } : {}),
        ...(this.draftPlatformFilter !== 'all' ? { platform: this.draftPlatformFilter } : {}),
        ...(this.draftProjectFilter !== 'all' ? { projectRoot: this.draftProjectFilter } : {}),
        ...(this.searchQuery.trim() ? { query: this.searchQuery.trim() } : {}),
      });
      this.draftsPayload = res;
      // Prune stale selections no longer in returned drafts
      const validKeys = new Set(res.drafts.map(draftKey));
      for (const k of Array.from(this.selectedDraftKeys)) {
        if (!validKeys.has(k)) this.selectedDraftKeys.delete(k);
      }
    } catch {
      // Keep previous drafts snapshot
    } finally {
      this.hasLoadedDrafts = true;
      this.loadingDrafts = false;
    }
  }

  private switchTab(tab: HubTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.openCardMenuRoot = null;
    this.root.dataset.tab = tab;
    if (tab === 'drafts' && !this.hasLoadedDrafts && this.draftsPayload.drafts.length === 0) {
      this.loadingDrafts = true;
    }
    this.syncTabButtons();
    this.updateSegmentedThumb();
    this.renderBody();
    if (tab === 'drafts') {
      void this.refreshDraftsOnly().then(() => {
        this.syncHeaderCounts();
        if (this.openState && this.activeTab === 'drafts') this.renderBody();
      });
    } else {
      void this.refreshIfStale(HUB_STALE_REFRESH_COOLDOWN_MS);
    }
  }

  private buildShellDom(): void {
    this.root.innerHTML = `
      <header class="hub-topbar">
        <div class="hub-topbar-left">
          <button type="button" class="hub-icon-btn hub-back-icon-btn" id="hub-btn-back-canvas" aria-label="Return to Canvas" title="Return to Canvas (Esc)">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10.25 3.25L5.5 8l4.75 4.75" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <span class="hub-divider-v" aria-hidden="true"></span>
          <nav class="hub-seg" id="hub-nav-seg" aria-label="Studio Sections">
            <span class="hub-seg-thumb" id="hub-seg-thumb" aria-hidden="true"></span>
            <button type="button" class="hub-seg-btn" id="hub-tab-projects" data-tab="projects" data-active="true">
              <span>Projects</span>
              <span class="hub-seg-count" id="hub-count-projects">0</span>
            </button>
            <button type="button" class="hub-seg-btn" id="hub-tab-drafts" data-tab="drafts" data-active="false">
              <span>Drafts</span>
              <span class="hub-seg-count" id="hub-count-drafts">0</span>
            </button>
          </nav>
        </div>

        <label class="hub-search" for="hub-search-input">
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="5.5" fill="currentColor" fill-opacity="0.10" stroke="currentColor" stroke-width="1.5"/>
            <path d="M13.2 13.2L16.8 16.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <input id="hub-search-input" class="hub-search-input" type="search" placeholder="Search projects &amp; boards…" autocomplete="off" />
          <button type="button" id="hub-search-clear" class="hub-search-clear" hidden aria-label="Clear search">×</button>
          <span class="hub-kbd" aria-hidden="true">⌘K</span>
        </label>

        <div class="hub-topbar-right">
          <button type="button" class="hub-icon-btn" id="hub-btn-refresh" aria-label="Refresh projects" title="Refresh projects">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M16.25 10a6.25 6.25 0 1 1-1.6-4.18" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
              <path d="M16.25 3.75v2.75h-2.75" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <button type="button" class="hub-icon-btn" id="hub-btn-theme" aria-label="Toggle theme" title="Toggle Dark / Light"></button>
          <button type="button" class="hub-ghost-btn" id="hub-btn-game-cg">Game &amp; CG</button>
          <button type="button" class="hub-primary-btn" id="hub-btn-new-project">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 3.25V12.75M3.25 8H12.75" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            </svg>
            <span>New Project</span>
          </button>
        </div>
      </header>

      <div class="hub-scroll" id="hub-scroll">
        <main class="hub-main" id="hub-main"></main>
      </div>

      <aside class="hub-bulk-dock" id="hub-bulk-dock" data-open="false" aria-label="Bulk actions"></aside>

      <div class="hub-modal-backdrop" id="hub-modal-backdrop" data-open="false"></div>
    `;
    this.syncThemeButton();
  }

  private bindEvents(): void {
    const { signal } = this.ac;

    this.root.querySelector('#hub-tab-projects')?.addEventListener('click', () => this.switchTab('projects'), { signal });
    this.root.querySelector('#hub-tab-drafts')?.addEventListener('click', () => this.switchTab('drafts'), { signal });
    this.root.querySelector('#hub-btn-back-canvas')?.addEventListener('click', () => this.close(), { signal });
    this.root.querySelector('#hub-btn-refresh')?.addEventListener('click', () => {
      void this.refreshData();
    }, { signal });
    this.root.querySelector('#hub-btn-theme')?.addEventListener('click', () => {
      this.host.onToggleTheme();
      this.syncThemeButton();
    }, { signal });
    this.root.querySelector('#hub-btn-new-project')?.addEventListener('click', () => this.openNewProjectModal(), { signal });
    this.root.querySelector('#hub-btn-game-cg')?.addEventListener('click', () => this.openNewProjectModal('game'), { signal });

    const searchInput = this.root.querySelector<HTMLInputElement>('#hub-search-input');
    const clearBtn = this.root.querySelector<HTMLButtonElement>('#hub-search-clear');
    searchInput?.addEventListener(
      'input',
      () => {
        this.searchQuery = searchInput.value;
        if (clearBtn) clearBtn.hidden = !this.searchQuery;
        if (this.activeTab === 'projects') {
          this.renderBody();
        } else {
          if (this.searchTimer) clearTimeout(this.searchTimer);
          this.searchTimer = setTimeout(() => {
            void this.refreshDraftsOnly().then(() => {
              this.syncHeaderCounts();
              if (this.openState && this.activeTab === 'drafts') this.renderBody();
            });
          }, 120);
        }
      },
      { signal },
    );
    clearBtn?.addEventListener(
      'click',
      () => {
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        this.searchQuery = '';
        if (clearBtn) clearBtn.hidden = true;
        if (this.activeTab === 'projects') {
          this.renderBody();
        } else {
          void this.refreshDraftsOnly().then(() => {
            this.syncHeaderCounts();
            if (this.openState && this.activeTab === 'drafts') this.renderBody();
          });
        }
      },
      { signal },
    );

    // Bulk Action Dock bindings (Projects & Drafts)
    const dock = this.root.querySelector<HTMLElement>('#hub-bulk-dock');
    dock?.addEventListener(
      'click',
      (ev) => {
        const target = ev.target as HTMLElement | null;
        const projBtn = target?.closest<HTMLButtonElement>('[data-proj-bulk-action]');
        if (projBtn?.dataset.projBulkAction) {
          void this.handleProjectBulkAction(projBtn.dataset.projBulkAction);
          return;
        }
        const btn = target?.closest<HTMLButtonElement>('[data-bulk-action]');
        if (!btn) return;
        const action = btn.dataset.bulkAction;
        if (action) void this.handleBulkAction(action);
      },
      { signal },
    );

    // Close card menu on outside click inside overlay
    this.root.addEventListener(
      'click',
      (ev) => {
        if (!this.openCardMenuRoot) return;
        const target = ev.target as HTMLElement | null;
        if (target?.closest('.proj-card-menu') || target?.closest('.proj-more-btn')) return;
        this.openCardMenuRoot = null;
        this.renderBody();
      },
      { signal },
    );

    // Modal backdrop click-away
    const modalBackdrop = this.root.querySelector<HTMLElement>('#hub-modal-backdrop');
    modalBackdrop?.addEventListener(
      'click',
      (ev) => {
        if (ev.target === modalBackdrop && this.modal && !this.modal.busy) {
          this.modal = null;
          this.renderModal();
        }
      },
      { signal },
    );

    // Capture Cmd/Ctrl+K while Hub is open so search focuses cleanly without opening Ask popover behind Hub
    window.addEventListener(
      'keydown',
      (ev: KeyboardEvent) => {
        if (!this.openState) return;
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const inp = this.root.querySelector<HTMLInputElement>('#hub-search-input');
          inp?.focus();
          inp?.select();
        }
      },
      { capture: true, signal },
    );

    window.addEventListener('resize', () => {
      if (this.openState) this.updateSegmentedThumb();
    }, { signal });
  }

  private syncTabButtons(): void {
    const pBtn = this.root.querySelector<HTMLElement>('#hub-tab-projects');
    const dBtn = this.root.querySelector<HTMLElement>('#hub-tab-drafts');
    if (pBtn) pBtn.dataset.active = String(this.activeTab === 'projects');
    if (dBtn) dBtn.dataset.active = String(this.activeTab === 'drafts');
  }

  private syncHeaderCounts(): void {
    const pCount = this.root.querySelector('#hub-count-projects');
    const dCount = this.root.querySelector('#hub-count-drafts');
    const visibleProjects = this.projects.filter((p) => !p.archived).length;
    if (pCount) pCount.textContent = String(visibleProjects || this.projects.length);
    const totalDrafts =
      this.draftsPayload.statusCounts.all > 0
        ? this.draftsPayload.statusCounts.all
        : this.projects.reduce((acc, p) => acc + p.boardCount, 0);
    if (dCount) dCount.textContent = String(totalDrafts);
  }

  private updateSegmentedThumb(): void {
    const thumb = this.root.querySelector<HTMLElement>('#hub-seg-thumb');
    const activeBtn = this.root.querySelector<HTMLElement>(
      this.activeTab === 'projects' ? '#hub-tab-projects' : '#hub-tab-drafts',
    );
    if (!thumb || !activeBtn) return;
    const left = activeBtn.offsetLeft;
    const width = activeBtn.offsetWidth;
    if (width <= 0) return;
    thumb.style.width = `${width}px`;
    thumb.style.transform = `translateX(${left}px)`;
  }

  private getFilteredSortedProjects(): HubProjectItem[] {
    const q = this.searchQuery.trim().toLowerCase();
    const filtered = this.projects.filter((p) => {
      if (this.sourceFilter === 'archived') {
        if (!p.archived) return false;
      } else {
        if (p.archived) return false;
        if (this.sourceFilter === 'linked' && !p.linkedWorkspacePath) return false;
        if (this.sourceFilter === 'unlinked' && Boolean(p.linkedWorkspacePath)) return false;
        if ((this.sourceFilter === 'repo' || this.sourceFilter === 'standalone') && p.source !== this.sourceFilter) {
          return false;
        }
      }
      if (this.agProjectFilter !== 'all' && p.linkedWorkspacePath !== this.agProjectFilter) {
        return false;
      }
      if (this.projectPlatformFilter !== 'all') {
        const pf = this.projectPlatformFilter.toLowerCase();
        const hasPlat =
          p.platforms.some((pl) => pl.toLowerCase() === pf) ||
          p.previewBoards.some((b) => b.platform.toLowerCase() === pf);
        if (!hasPlat) return false;
      }
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        p.rootPath.toLowerCase().includes(q) ||
        (p.linkedProjectName ?? '').toLowerCase().includes(q) ||
        (p.linkedWorkspacePath ?? '').toLowerCase().includes(q) ||
        p.platforms.some((pl) => pl.toLowerCase().includes(q)) ||
        p.previewBoards.some((b) => b.label.toLowerCase().includes(q)) ||
        (p.boardLabels?.some((lbl) => lbl.toLowerCase().includes(q)) ?? false)
      );
    });

    const sorted = filtered.slice();
    if (this.projectSort === 'name') {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    } else if (this.projectSort === 'boards') {
      sorted.sort(
        (a, b) =>
          b.boardCount - a.boardCount ||
          (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0),
      );
    } else {
      sorted.sort((a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0));
    }
    return sorted;
  }

  private syncBulkDock(): void {
    const dock = this.root.querySelector<HTMLElement>('#hub-bulk-dock');
    if (!dock) return;

    if (this.activeTab === 'projects') {
      const count = this.selectedProjectRoots.size;
      dock.dataset.open = String(count > 0);
      if (count === 0) {
        dock.replaceChildren();
        return;
      }
      const visible = this.getFilteredSortedProjects();
      const allVisibleSelected =
        visible.length > 0 && visible.every((p) => this.selectedProjectRoots.has(p.rootPath));
      const inArchived = this.sourceFilter === 'archived';
      dock.innerHTML = `
        <span class="bulk-count" id="hub-bulk-count">${count} selected</span>
        ${
          visible.length > 1 && !allVisibleSelected
            ? `<button type="button" class="bulk-btn" data-proj-bulk-action="select-all">Select all (${visible.length})</button>`
            : ''
        }
        <button type="button" class="bulk-btn" data-proj-bulk-action="${inArchived ? 'unarchive' : 'archive'}">${inArchived ? 'Restore' : 'Archive'}</button>
        <button type="button" class="bulk-btn bulk-btn--danger" data-proj-bulk-action="delete">Delete</button>
        <button type="button" class="bulk-btn" data-proj-bulk-action="clear">Clear</button>
      `;
      return;
    }

    const count = this.selectedDraftKeys.size;
    dock.dataset.open = String(count > 0);
    if (count === 0) {
      dock.replaceChildren();
      return;
    }
    dock.innerHTML = `
      <span class="bulk-count" id="hub-bulk-count">${count} selected</span>
      <button type="button" class="bulk-btn bulk-btn--primary" data-bulk-action="open">Open in Canvas</button>
      <button type="button" class="bulk-btn" data-bulk-action="move">Move to Project…</button>
      <button type="button" class="bulk-btn" data-bulk-action="approve">Approve</button>
      <button type="button" class="bulk-btn" data-bulk-action="archive">Archive</button>
      <button type="button" class="bulk-btn bulk-btn--danger" data-bulk-action="delete">Delete</button>
      <button type="button" class="bulk-btn" data-bulk-action="clear">Clear</button>
    `;
  }

  private getActiveProject(): HubProjectItem | undefined {
    const root = this.getActiveProjectRoot();
    if (root) {
      const exact = this.projects.find((p) => p.rootPath === root);
      if (exact) return exact;
    }
    return this.projects.find((p) => !p.archived) ?? this.projects[0];
  }

  private renderBody(): void {
    const main = this.root.querySelector<HTMLElement>('#hub-main');
    if (!main) return;
    this.previewRenderEpoch += 1;
    this.teardownPreviewObservers();
    this.syncHeaderCounts();
    if (this.activeTab === 'projects') {
      this.renderProjectsView(main);
    } else {
      this.renderDraftsView(main);
    }
    this.syncBulkDock();
    this.hydratePreviewSlots(main);
  }

  // --------------------------------------------------------------------------
  // Projects View
  // --------------------------------------------------------------------------

  private getStartChatButtonLabel(): string {
    return this.host.isLiveChat() ? 'Continue in Chat' : 'Open in Chat';
  }

  private renderProjectsView(main: HTMLElement): void {
    const q = this.searchQuery.trim().toLowerCase();
    const nonArchived = this.projects.filter((p) => !p.archived);
    const archivedList = this.projects.filter((p) => p.archived);
    const linkedCount = nonArchived.filter((p) => Boolean(p.linkedWorkspacePath)).length;
    const unlinkedCount = nonArchived.length - linkedCount;
    const archivedCount = archivedList.length;
    const totalBoards = nonArchived.reduce((acc, p) => acc + p.boardCount, 0);
    const totalInReview = nonArchived.reduce((acc, p) => acc + p.inReviewCount, 0);
    const totalApproved = nonArchived.reduce((acc, p) => acc + p.approvedCount, 0);

    const filtered = this.getFilteredSortedProjects();
    const activeProj = this.getActiveProject();
    const activeRoot = activeProj?.rootPath;

    const platformOptions = Array.from(
      new Set(
        this.projects
          .flatMap((p) => p.platforms)
          .filter(Boolean),
      ),
    );
    const platformOptionsHtml = [
      `<option value="all"${this.projectPlatformFilter === 'all' ? ' selected' : ''}>All Platforms</option>`,
      ...platformOptions.map(
        (pl) =>
          `<option value="${escapeHtmlAttr(pl)}"${this.projectPlatformFilter === pl ? ' selected' : ''}>${escapeHtml(formatPlatformLabel(pl, false))}</option>`,
      ),
    ].join('');

    const subtitleParts = [
      `${nonArchived.length} ${nonArchived.length === 1 ? 'project' : 'projects'}`,
      `${totalBoards} ${totalBoards === 1 ? 'board' : 'boards'}`,
    ];
    if (totalInReview > 0) subtitleParts.push(`${totalInReview} in review`);
    if (totalApproved > 0) subtitleParts.push(`${totalApproved} approved`);

    const matchingDraftCount = q
      ? this.draftsPayload.drafts.filter(
          (d) =>
            d.label.toLowerCase().includes(q) ||
            d.boardId.toLowerCase().includes(q) ||
            d.projectTitle.toLowerCase().includes(q),
        ).length
      : 0;
    const crossSearchHintHtml =
      q && matchingDraftCount > 0
        ? `<button type="button" class="hub-cross-search-btn" id="hub-view-matching-drafts">View ${matchingDraftCount} matching ${matchingDraftCount === 1 ? 'board' : 'boards'} in Drafts →</button>`
        : '';

    const activeContextPill = activeProj
      ? activeProj.linkedProjectName
        ? `<span class="bound-context-pill" title="${escapeHtmlAttr(activeProj.linkedWorkspacePath ?? activeProj.rootPath)}"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4.5" cy="4" r="1.75" stroke="currentColor" stroke-width="1.4"/><circle cx="11.5" cy="4" r="1.75" stroke="currentColor" stroke-width="1.4"/><circle cx="4.5" cy="12" r="1.75" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 5.75v4.5M11.5 5.75c0 2.5-7 1.75-7 4.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>${escapeHtml(activeProj.linkedProjectName)}</span>`
        : activeProj.source === 'repo'
          ? `<span class="bound-context-pill" title="${escapeHtmlAttr(activeProj.rootPath)}"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4.5" cy="4" r="1.75" stroke="currentColor" stroke-width="1.4"/><circle cx="11.5" cy="4" r="1.75" stroke="currentColor" stroke-width="1.4"/><circle cx="4.5" cy="12" r="1.75" stroke="currentColor" stroke-width="1.4"/><path d="M4.5 5.75v4.5M11.5 5.75c0 2.5-7 1.75-7 4.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/></svg>${escapeHtml(formatRepoBasename(activeProj.rootPath))}</span>`
          : `<span class="bound-context-pill" title="${escapeHtmlAttr(activeProj.rootPath)}">Standalone${activeProj.platforms[0] ? ` · ${escapeHtml(formatPlatformLabel(activeProj.platforms[0], false))}` : ''}</span>`
      : '';

    const boundStripHtml = activeProj
      ? `
        <section class="bound-strip" aria-label="Active chat project">
          <div class="bound-strip-left">
            <span class="hub-live-dot" aria-hidden="true"></span>
            <span class="bound-tag">${activeProj.isProjectDefault ? 'Default for /design' : 'Active in Chat'}</span>
            <span class="bound-name">${escapeHtml(activeProj.title)}</span>
            ${activeContextPill}
          </div>
          <div class="bound-strip-actions">
            <button type="button" class="hub-ghost-btn" id="hub-bound-start-chat" ${this.startingChatRoot === activeProj.rootPath ? 'disabled' : ''}>${this.startingChatRoot === activeProj.rootPath ? 'Opening…' : activeProj.linkedProjectName && !this.host.isLiveChat() ? `Open in ${activeProj.linkedProjectName}` : this.getStartChatButtonLabel()}</button>
            <button type="button" class="hub-primary-btn" id="hub-bound-open-canvas">Resume Canvas →</button>
          </div>
        </section>
      `
      : '';

    const agSelectOptions = [
      `<option value="all"${this.agProjectFilter === 'all' ? ' selected' : ''}>All AGY Projects</option>`,
      ...this.antigravityProjects.map(
        (ag) =>
          `<option value="${escapeHtmlAttr(ag.workspacePath)}"${this.agProjectFilter === ag.workspacePath ? ' selected' : ''}>⎇ ${escapeHtml(ag.name)} (${ag.linkedDesignCount})</option>`,
      ),
    ].join('');
    const agFilterSelectHtml =
      this.antigravityProjects.length > 0
        ? `<select id="hub-ag-project-filter" class="hub-select" aria-label="Filter by Antigravity project">${agSelectOptions}</select>`
        : '';

    const hasSelection = this.selectedProjectRoots.size > 0;
    const cardsHtml =
      this.loadingProjects && this.projects.length === 0
        ? this.renderProjectsSkeletonGrid()
        : filtered.length === 0
          ? `
            <div class="hub-empty-state">
              <div class="hub-empty-title">${
                this.sourceFilter === 'archived'
                  ? 'No archived projects'
                  : q || this.projectPlatformFilter !== 'all' || this.agProjectFilter !== 'all'
                    ? 'No matching projects'
                    : 'No design projects yet'
              }</div>
              <div class="hub-empty-sub">${
                this.sourceFilter === 'archived'
                  ? 'Archived workspaces will appear here and can be restored anytime.'
                  : q || this.projectPlatformFilter !== 'all' || this.agProjectFilter !== 'all'
                    ? 'Try clearing your search, platform, or Antigravity project filter to view all workspaces.'
                    : 'Create your first workspace to organize artboards, tokens, and drafts across conversations.'
              }</div>
              ${
                this.sourceFilter === 'archived' || this.agProjectFilter !== 'all'
                  ? `<button type="button" class="hub-ghost-btn" data-empty-reset-filter="true">Back to All Projects</button>`
                  : `<button type="button" class="hub-primary-btn" data-empty-new-project="true">+ New Project</button>`
              }
            </div>
          `
          : this.projectViewMode === 'list'
            ? `<section class="projects-list" data-selecting="${hasSelection}" aria-label="Projects list">${filtered
                .map((p) => this.renderProjectRowHtml(p, Boolean(activeRoot && p.rootPath === activeRoot)))
                .join('')}</section>`
            : `<section class="projects-grid" data-selecting="${hasSelection}" aria-label="Projects grid">${filtered
                .map((p) => this.renderProjectCardHtml(p, Boolean(activeRoot && p.rootPath === activeRoot)))
                .join('')}</section>`;

    main.innerHTML = `
      ${boundStripHtml}
      <div class="hub-head-row">
        <div class="hub-head-title-group">
          <h1 class="hub-title">Projects</h1>
          <p class="hub-subtitle">${escapeHtml(subtitleParts.join(' · '))}</p>
          ${crossSearchHintHtml}
        </div>
      </div>
      <div class="projects-toolbar">
        <div class="hub-filters" role="group" aria-label="Filter projects by link status">
          <button type="button" class="hub-chip" data-source-filter="all" data-active="${this.sourceFilter === 'all'}">All <span class="chip-count">${nonArchived.length}</span></button>
          <button type="button" class="hub-chip" data-source-filter="linked" data-active="${this.sourceFilter === 'linked'}">Linked <span class="chip-count">${linkedCount}</span></button>
          <button type="button" class="hub-chip" data-source-filter="unlinked" data-active="${this.sourceFilter === 'unlinked'}">Unlinked <span class="chip-count">${unlinkedCount}</span></button>
          <button type="button" class="hub-chip" data-source-filter="archived" data-active="${this.sourceFilter === 'archived'}">Archived <span class="chip-count">${archivedCount}</span></button>
        </div>
        <div class="projects-controls-right">
          ${agFilterSelectHtml}
          <select id="hub-projects-platform-filter" class="hub-select" aria-label="Filter projects by platform">${platformOptionsHtml}</select>
          <select id="hub-projects-sort" class="hub-select" aria-label="Sort projects">
            <option value="updated"${this.projectSort === 'updated' ? ' selected' : ''}>Sort: Last edited</option>
            <option value="name"${this.projectSort === 'name' ? ' selected' : ''}>Sort: Name A–Z</option>
            <option value="boards"${this.projectSort === 'boards' ? ' selected' : ''}>Sort: Most boards</option>
          </select>
          <div class="hub-view-toggle" role="group" aria-label="Project layout">
            <button type="button" class="hub-view-btn" data-project-view="grid" data-active="${this.projectViewMode === 'grid'}" title="Grid view" aria-label="Grid view">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.35"/><rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.35"/><rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.35"/><rect x="9" y="9" width="5" height="5" rx="1.2" stroke="currentColor" stroke-width="1.35"/></svg>
            </button>
            <button type="button" class="hub-view-btn" data-project-view="list" data-active="${this.projectViewMode === 'list'}" title="List view" aria-label="List view">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg>
            </button>
          </div>
        </div>
      </div>
      ${cardsHtml}
    `;

    // Wire source filter pills & Antigravity project dropdown
    main.querySelectorAll<HTMLButtonElement>('[data-source-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = (btn.dataset.sourceFilter as HubSourceFilter) ?? 'all';
        if (next !== this.sourceFilter) {
          this.sourceFilter = next;
          this.selectedProjectRoots.clear();
          this.openCardMenuRoot = null;
          this.renderBody();
        }
      });
    });

    main.querySelector<HTMLSelectElement>('#hub-ag-project-filter')?.addEventListener('change', (ev) => {
      this.agProjectFilter = (ev.target as HTMLSelectElement).value || 'all';
      this.selectedProjectRoots.clear();
      this.renderBody();
    });

    main.querySelector<HTMLSelectElement>('#hub-projects-platform-filter')?.addEventListener('change', (ev) => {
      this.projectPlatformFilter = (ev.target as HTMLSelectElement).value;
      this.selectedProjectRoots.clear();
      this.renderBody();
    });

    main.querySelector<HTMLSelectElement>('#hub-projects-sort')?.addEventListener('change', (ev) => {
      this.projectSort = (ev.target as HTMLSelectElement).value as HubProjectSortMode;
      this.renderBody();
    });

    main.querySelectorAll<HTMLButtonElement>('[data-project-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.projectView === 'list' ? 'list' : 'grid';
        if (mode !== this.projectViewMode) {
          this.projectViewMode = mode;
          this.openCardMenuRoot = null;
          this.renderBody();
        }
      });
    });

    main.querySelector<HTMLButtonElement>('#hub-view-matching-drafts')?.addEventListener('click', () => {
      this.switchTab('drafts');
    });

    main.querySelector<HTMLButtonElement>('[data-empty-reset-filter]')?.addEventListener('click', () => {
      this.sourceFilter = 'all';
      this.agProjectFilter = 'all';
      this.projectPlatformFilter = 'all';
      this.renderBody();
    });

    main.querySelector<HTMLButtonElement>('[data-empty-new-project]')?.addEventListener('click', () => {
      this.openNewProjectModal();
    });

    if (activeProj) {
      main.querySelector('#hub-bound-open-canvas')?.addEventListener('click', () => {
        void this.openProjectAndClose(activeProj);
      });
      main.querySelector('#hub-bound-start-chat')?.addEventListener('click', () => {
        void this.handleStartChat(activeProj);
      });
    }

    // Wire project cards & rows (grid & list)
    main.querySelectorAll<HTMLElement>('.proj-card, .proj-row').forEach((card) => {
      const rootPath = card.dataset.projectRoot ?? '';
      const proj = this.projects.find((p) => p.rootPath === rootPath);
      if (!proj) return;

      const toggleProjectSelect = () => {
        if (this.selectedProjectRoots.has(proj.rootPath)) {
          this.selectedProjectRoots.delete(proj.rootPath);
        } else {
          this.selectedProjectRoots.add(proj.rootPath);
        }
        card.dataset.selected = String(this.selectedProjectRoots.has(proj.rootPath));
        const check = card.querySelector<HTMLElement>('.proj-check');
        if (check) check.setAttribute('aria-checked', String(this.selectedProjectRoots.has(proj.rootPath)));
        const container = card.closest<HTMLElement>('.projects-grid, .projects-list');
        if (container) container.dataset.selecting = String(this.selectedProjectRoots.size > 0);
        this.syncBulkDock();
      };

      card.querySelector<HTMLElement>('.proj-check')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        toggleProjectSelect();
      });

      card.querySelector<HTMLButtonElement>('.proj-quick-bind')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.bindProject(proj);
      });

      card.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement | null;
        if (
          target?.closest('.proj-more-btn') ||
          target?.closest('.proj-card-menu') ||
          target?.closest('.proj-check') ||
          target?.closest('.proj-quick-bind')
        ) {
          return;
        }
        if (ev.metaKey || ev.ctrlKey || this.selectedProjectRoots.size > 0) {
          toggleProjectSelect();
          return;
        }
        void this.openProjectAndClose(proj);
      });

      card.addEventListener('dblclick', (ev) => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest('.proj-more-btn') || target?.closest('.proj-card-menu')) return;
        void this.openProjectAndClose(proj);
      });

      card.querySelector<HTMLButtonElement>('.proj-more-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.openCardMenuRoot = this.openCardMenuRoot === proj.rootPath ? null : proj.rootPath;
        this.renderBody();
        if (this.openCardMenuRoot) {
          const openCard = main.querySelector<HTMLElement>('[data-menu-open="true"]');
          const menuEl = openCard?.querySelector<HTMLElement>('.proj-card-menu');
          const scrollEl = this.root.querySelector<HTMLElement>('.hub-scroll');
          if (openCard && menuEl && scrollEl) {
            const scrollRect = scrollEl.getBoundingClientRect();
            const menuRect = menuEl.getBoundingClientRect();
            if (menuRect.bottom > scrollRect.bottom - 12 && openCard.getBoundingClientRect().top - scrollRect.top > menuRect.height) {
              menuEl.dataset.placement = 'top';
            }
          }
        }
      });

      card.querySelectorAll<HTMLButtonElement>('[data-proj-action]').forEach((item) => {
        item.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const action = item.dataset.projAction;
          this.openCardMenuRoot = null;
          if (action === 'open') {
            void this.openProjectAndClose(proj);
          } else if (action === 'bind') {
            void this.bindProject(proj);
          } else if (action === 'link-project') {
            const initialWs =
              proj.linkedWorkspacePath ||
              this.currentAntigravityWorkspace ||
              this.antigravityProjects[0]?.workspacePath ||
              '';
            this.modal = {
              kind: 'link-project',
              project: proj,
              workspacePath: initialWs,
              customPath: '',
              setAsDefault: true,
            };
            this.renderModal();
          } else if (action === 'set-default' && proj.linkedWorkspacePath) {
            void this.runLinkProject({
              action: 'set-default',
              designProjectRoot: proj.rootPath,
              workspacePath: proj.linkedWorkspacePath,
            });
          } else if (action === 'unlink-project') {
            void this.runLinkProject({
              action: 'unlink',
              designProjectRoot: proj.rootPath,
            });
          } else if (action === 'rename') {
            this.modal = { kind: 'rename-project', project: proj, title: proj.title };
            this.renderModal();
          } else if (action === 'archive' || action === 'unarchive') {
            void this.runManageProject(proj.rootPath, action);
          } else if (action === 'delete') {
            this.modal = { kind: 'delete-project', project: proj };
            this.renderModal();
          }
        });
      });
    });
  }

  private renderProjectsSkeletonGrid(): string {
    const cards = Array.from({ length: 3 }, () => `
      <article class="proj-card proj-card--skeleton" aria-hidden="true">
        <div class="proj-stage">
          <div class="hub-skel-stage ag-shimmer"></div>
        </div>
        <div class="proj-meta">
          <div class="proj-meta-top">
            <span class="hub-skel-line hub-skel-line--title ag-shimmer"></span>
            <span class="hub-skel-line hub-skel-line--time ag-shimmer"></span>
          </div>
          <div class="proj-meta-sub">
            <span class="hub-skel-line hub-skel-line--sub ag-shimmer"></span>
            <span class="hub-skel-line hub-skel-line--plat ag-shimmer"></span>
          </div>
        </div>
      </article>
    `).join('');
    return `<section class="projects-grid" role="status" aria-busy="true" aria-label="Loading design projects">${cards}</section>`;
  }

  private renderDraftsSkeletonGrid(): string {
    const cards = Array.from({ length: 6 }, () => `
      <article class="draft-card draft-card--skeleton" aria-hidden="true">
        <div class="draft-thumb">
          <div class="hub-skel-stage ag-shimmer"></div>
        </div>
        <div class="draft-body">
          <span class="hub-skel-line hub-skel-line--title ag-shimmer"></span>
          <div class="draft-foot">
            <span class="hub-skel-line hub-skel-line--sub ag-shimmer"></span>
            <span class="hub-skel-line hub-skel-line--time ag-shimmer"></span>
          </div>
        </div>
      </article>
    `).join('');
    return `<section class="drafts-grid" role="status" aria-busy="true" aria-label="Loading drafts">${cards}</section>`;
  }

  private renderProjectStatusSummary(proj: HubProjectItem): string {
    if (proj.inReviewCount > 0) {
      return `<span><span class="hub-dot hub-dot--review"></span>${proj.inReviewCount} in review</span>`;
    }
    if (proj.approvedCount > 0) {
      return proj.approvedCount === proj.boardCount
        ? `<span><span class="hub-dot hub-dot--approved"></span>Approved</span>`
        : `<span><span class="hub-dot hub-dot--approved"></span>${proj.approvedCount} approved</span>`;
    }
    if (proj.boardCount === 0) {
      return `<span>Empty</span>`;
    }
    return '';
  }

  private renderProjectSourceInline(proj: HubProjectItem): string {
    if (proj.archived) {
      return `<span class="proj-source-inline">Archived</span>`;
    }
    const repoIcon = `<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="4.5" cy="4" r="1.65" stroke="currentColor" stroke-width="1.35"/><circle cx="11.5" cy="4" r="1.65" stroke="currentColor" stroke-width="1.35"/><circle cx="4.5" cy="12" r="1.65" stroke="currentColor" stroke-width="1.35"/><path d="M4.5 5.65v4.7M11.5 5.65c0 2.5-7 1.75-7 4.7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
    if (proj.linkedProjectName) {
      return `<span class="proj-source-inline proj-source-inline--linked" title="${escapeHtmlAttr(proj.linkedWorkspacePath ?? proj.rootPath)}">${repoIcon}${escapeHtml(proj.linkedProjectName)}${proj.isProjectDefault ? ' · Default' : ''}</span>`;
    }
    if (proj.source === 'repo') {
      return `<span class="proj-source-inline" title="${escapeHtmlAttr(proj.rootPath)}">${repoIcon}Repo</span>`;
    }
    return `<span class="proj-source-inline">Unlinked</span>`;
  }

  private renderProjectMenuHtml(proj: HubProjectItem): string {
    const canLink = Boolean(this.host.onLinkProject);
    const linkMenuHtml = canLink
      ? `
          <button type="button" class="proj-menu-item" role="menuitem" data-proj-action="link-project"><span>${proj.linkedWorkspacePath ? 'Change Linked Project…' : 'Link to Project…'}</span></button>
          ${proj.linkedWorkspacePath && !proj.isProjectDefault ? `<button type="button" class="proj-menu-item" role="menuitem" data-proj-action="set-default"><span>Set as Project Default</span></button>` : ''}
          ${proj.linkedWorkspacePath && proj.source !== 'repo' ? `<button type="button" class="proj-menu-item" role="menuitem" data-proj-action="unlink-project"><span>Unlink from Project</span></button>` : ''}
          <div class="proj-menu-sep"></div>
        `
      : '';
    return `
      <div class="proj-card-menu" role="menu" aria-label="Project actions">
        <button type="button" class="proj-menu-item" role="menuitem" data-proj-action="open"><span>Open Canvas</span><span>→</span></button>
        ${!proj.archived ? `<button type="button" class="proj-menu-item" role="menuitem" data-proj-action="bind"><span>Use in Chat</span></button>` : ''}
        ${linkMenuHtml}
        <button type="button" class="proj-menu-item" role="menuitem" data-proj-action="rename"><span>Rename…</span></button>
        <div class="proj-menu-sep"></div>
        <button type="button" class="proj-menu-item" role="menuitem" data-proj-action="${proj.archived ? 'unarchive' : 'archive'}"><span>${proj.archived ? 'Restore' : 'Archive'}</span></button>
        <button type="button" class="proj-menu-item proj-menu-item--danger" role="menuitem" data-proj-action="delete"><span>Delete…</span></button>
      </div>
    `;
  }

  private renderProjectCardHtml(proj: HubProjectItem, isBound: boolean): string {
    const firstBoard = proj.previewBoards[0];
    const stageIsLight = firstBoard ? isLightHexOrRgb(firstBoard.dominantBg) : false;
    const selected = this.selectedProjectRoots.has(proj.rootPath);
    const platSummary = formatProjectPlatforms(proj.platforms, firstBoard?.platform);
    const statusLine = this.renderProjectStatusSummary(proj);
    const menuOpen = this.openCardMenuRoot === proj.rootPath;

    return `
      <article class="proj-card" data-project-root="${escapeHtmlAttr(proj.rootPath)}" data-source="${proj.source}" data-bound="${isBound}" data-archived="${Boolean(proj.archived)}" data-selected="${selected}" data-menu-open="${menuOpen}">
        <div class="proj-stage ${stageIsLight ? 'proj-stage--light' : ''}">
          <span class="proj-check" role="checkbox" aria-checked="${selected}" aria-label="Select ${escapeHtmlAttr(proj.title)}">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 6.2L5 8.7L9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
          ${
            !isBound && !proj.archived
              ? `<button type="button" class="proj-quick-bind" title="Bind ${escapeHtmlAttr(proj.title)} to Chat">Use in Chat</button>`
              : ''
          }
          ${this.renderProjectMiniatures(proj.rootPath, proj.previewBoards, stageIsLight)}
        </div>
        <div class="proj-meta">
          <div class="proj-meta-top">
            <span class="proj-name-wrap">
              <span class="proj-name" title="${escapeHtmlAttr(proj.title)}">${escapeHtml(proj.title)}</span>
              ${isBound ? `<span class="proj-active-badge">Active</span>` : ''}
            </span>
            <span class="proj-top-right">
              <span class="proj-time">${escapeHtml(formatRelativeTime(proj.updatedAt))}</span>
              <button type="button" class="proj-more-btn" aria-label="Project options" aria-expanded="${menuOpen}" title="More actions">
                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4.75" cy="10" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="15.25" cy="10" r="1.4"/></svg>
              </button>
            </span>
          </div>
          <div class="proj-meta-sub">
            <span class="proj-counts">
              <span>${proj.boardCount} ${proj.boardCount === 1 ? 'board' : 'boards'}</span>
              ${statusLine}
              ${this.renderProjectSourceInline(proj)}
            </span>
            <span class="plat-text">${escapeHtml(platSummary)}</span>
          </div>
        </div>
        ${menuOpen ? this.renderProjectMenuHtml(proj) : ''}
      </article>
    `;
  }

  private renderProjectRowHtml(proj: HubProjectItem, isBound: boolean): string {
    const firstBoard = proj.previewBoards[0];
    const light = firstBoard ? isLightHexOrRgb(firstBoard.dominantBg) : false;
    const selected = this.selectedProjectRoots.has(proj.rootPath);
    const platSummary = formatProjectPlatforms(proj.platforms, firstBoard?.platform);
    const statusLine = this.renderProjectStatusSummary(proj);
    const menuOpen = this.openCardMenuRoot === proj.rootPath;

    const thumbHtml = firstBoard
      ? `<div class="hub-preview-slot hub-preview-slot--row ${light ? 'hub-preview-slot--light' : ''}"
              data-preview-slot="true"
              data-preview-variant="${isPhoneGeometry(firstBoard.platform, firstBoard.w, firstBoard.h) ? 'phone' : 'desktop'}"
              data-preview-root="${escapeHtmlAttr(proj.rootPath)}"
              data-preview-board="${escapeHtmlAttr(firstBoard.id)}"
              data-preview-hash="${escapeHtmlAttr(firstBoard.contentHash ?? '')}"
              data-preview-w="${firstBoard.w}"
              data-preview-h="${firstBoard.h}"
              data-preview-platform="${escapeHtmlAttr(firstBoard.platform)}"
              aria-hidden="true">
           <span class="proj-row-thumb-fallback"></span>
         </div>`
      : `<div class="proj-row-thumb-empty" aria-hidden="true"></div>`;

    return `
      <article class="proj-row" data-project-root="${escapeHtmlAttr(proj.rootPath)}" data-source="${proj.source}" data-bound="${isBound}" data-archived="${Boolean(proj.archived)}" data-selected="${selected}" data-menu-open="${menuOpen}">
        <span class="proj-check proj-check--row" role="checkbox" aria-checked="${selected}" aria-label="Select ${escapeHtmlAttr(proj.title)}">
          <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 6.2L5 8.7L9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
        <div class="proj-row-thumb">${thumbHtml}</div>
        <div class="proj-row-main">
          <div class="proj-name-wrap">
            <span class="proj-name" title="${escapeHtmlAttr(proj.title)}">${escapeHtml(proj.title)}</span>
            ${isBound ? `<span class="proj-active-badge">Active</span>` : ''}
          </div>
          <div class="proj-row-sub">
            <span>${proj.boardCount} ${proj.boardCount === 1 ? 'board' : 'boards'}</span>
            ${statusLine}
            ${this.renderProjectSourceInline(proj)}
          </div>
        </div>
        <span class="proj-row-plat">${escapeHtml(platSummary)}</span>
        <span class="proj-row-time">${escapeHtml(formatRelativeTime(proj.updatedAt))}</span>
        <div class="proj-row-actions">
          ${
            !isBound && !proj.archived
              ? `<button type="button" class="proj-quick-bind proj-quick-bind--row" title="Bind ${escapeHtmlAttr(proj.title)} to Chat">Use in Chat</button>`
              : ''
          }
          <button type="button" class="proj-more-btn" aria-label="Project options" aria-expanded="${menuOpen}" title="More actions">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4.75" cy="10" r="1.4"/><circle cx="10" cy="10" r="1.4"/><circle cx="15.25" cy="10" r="1.4"/></svg>
          </button>
        </div>
        ${menuOpen ? this.renderProjectMenuHtml(proj) : ''}
      </article>
    `;
  }

  private renderProjectMiniatures(
    projectRoot: string,
    boards: HubPreviewBoard[],
    fallbackLight: boolean,
  ): string {
    if (boards.length === 0) {
      return `
        <div class="mini-empty-artboard" aria-hidden="true">
          <span>Empty canvas</span>
        </div>
      `;
    }
    const phones = boards.filter((b) => isPhoneGeometry(b.platform, b.w, b.h));
    const hasDocCompanion = boards.some((b) => (b.platform || '').toLowerCase() === 'doc');
    if (phones.length >= 2 || (phones.length === 1 && (boards.length === 1 || hasDocCompanion))) {
      return phones
        .slice(0, 2)
        .map((b, idx) => {
          const light = isLightHexOrRgb(b.dominantBg) || fallbackLight;
          const aspect = b.w > 0 && b.h > 0 ? b.w / b.h : 0.46;
          const slotH = 166;
          const slotW = Math.max(74, Math.min(108, Math.round(slotH * aspect)));
          return `
            <div class="hub-preview-slot hub-preview-slot--phone ${light ? 'hub-preview-slot--light' : ''}"
                 style="width:${slotW}px;height:${slotH}px;"
                 data-preview-slot="true"
                 data-preview-variant="phone"
                 data-preview-root="${escapeHtmlAttr(projectRoot)}"
                 data-preview-board="${escapeHtmlAttr(b.id)}"
                 data-preview-hash="${escapeHtmlAttr(b.contentHash ?? '')}"
                 data-preview-w="${b.w}"
                 data-preview-h="${b.h}"
                 data-preview-platform="${escapeHtmlAttr(b.platform)}"
                 aria-hidden="true">
              <div class="mini-phone ${light ? 'mini-phone--light' : ''}">
                <div class="mini-island"></div>
                <div class="mini-h ${light ? 'mini-h--dark' : ''}"></div>
                <div class="mini-block ${light ? 'mini-block--light' : ''}">
                  <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w70"></div>
                  <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w45"></div>
                </div>
                <div class="mini-block ${light ? 'mini-block--light' : ''}">
                  <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w70"></div>
                </div>
                ${idx === 0 ? `<div class="mini-btn ${light ? 'mini-btn--dark' : ''}"></div>` : ''}
              </div>
            </div>
          `;
        })
        .join('');
    }
    const lead = boards[0]!;
    const light = isLightHexOrRgb(lead.dominantBg) || fallbackLight;
    return `
      <div class="hub-preview-slot hub-preview-slot--desktop ${light ? 'hub-preview-slot--light' : ''}"
           data-preview-slot="true"
           data-preview-variant="desktop"
           data-preview-root="${escapeHtmlAttr(projectRoot)}"
           data-preview-board="${escapeHtmlAttr(lead.id)}"
           data-preview-hash="${escapeHtmlAttr(lead.contentHash ?? '')}"
           data-preview-w="${lead.w}"
           data-preview-h="${lead.h}"
           data-preview-platform="${escapeHtmlAttr(lead.platform)}"
           aria-hidden="true">
        <div class="mini-web ${light ? 'mini-web--paper' : ''}">
          <div class="mini-h ${light ? 'mini-h--dark' : ''}" style="width:46%"></div>
          <div class="mini-3col">
            <div class="mini-col-item ${light ? 'mini-col-item--light' : ''}">
              <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w70"></div>
              <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w45"></div>
            </div>
            <div class="mini-col-item ${light ? 'mini-col-item--light' : 'mini-col-item--selected'}">
              <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w70"></div>
              <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w45"></div>
            </div>
            <div class="mini-col-item ${light ? 'mini-col-item--light' : ''}">
              <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w70"></div>
              <div class="mini-line ${light ? 'mini-line--dark' : ''} mini-line--w45"></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // All Drafts View
  // --------------------------------------------------------------------------

  private renderDraftsView(main: HTMLElement): void {
    const counts = this.draftsPayload.statusCounts;
    const rawDrafts = this.draftsPayload.drafts.slice();

    // Client-side sort (server already filtered by status/platform/project/query)
    if (this.draftSort === 'name') {
      rawDrafts.sort((a, b) => a.label.localeCompare(b.label));
    } else if (this.draftSort === 'project') {
      rawDrafts.sort((a, b) => a.projectTitle.localeCompare(b.projectTitle) || a.label.localeCompare(b.label));
    } else {
      rawDrafts.sort((a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? ''));
    }

    const platformOptions = Array.from(
      new Set([
        ...this.projects.flatMap((p) => p.platforms),
        ...this.draftsPayload.drafts.map((d) => d.platform),
      ].filter(Boolean)),
    ).sort();

    const projectOptionsHtml = [
      `<option value="all"${this.draftProjectFilter === 'all' ? ' selected' : ''}>All Projects</option>`,
      ...this.projects.map(
        (p) =>
          `<option value="${escapeHtmlAttr(p.rootPath)}"${this.draftProjectFilter === p.rootPath ? ' selected' : ''}>${escapeHtml(p.title)}</option>`,
      ),
    ].join('');

    const platformOptionsHtml = [
      `<option value="all"${this.draftPlatformFilter === 'all' ? ' selected' : ''}>All Platforms</option>`,
      ...platformOptions.map(
        (pl) =>
          `<option value="${escapeHtmlAttr(pl)}"${this.draftPlatformFilter === pl ? ' selected' : ''}>${escapeHtml(formatPlatformLabel(pl, false))}</option>`,
      ),
    ].join('');

    const gridHtml =
      this.loadingDrafts && rawDrafts.length === 0
        ? this.renderDraftsSkeletonGrid()
        : rawDrafts.length === 0
          ? `
            <div class="hub-empty-state">
              <div class="hub-empty-title">No matching drafts or boards</div>
              <div class="hub-empty-sub">Adjust your status, project, platform, or search filters to view boards across all workspaces.</div>
            </div>
          `
          : `<section class="drafts-grid" aria-label="Cross-project drafts grid">${rawDrafts
              .map((d) => this.renderDraftCardHtml(d))
              .join('')}</section>`;

    main.innerHTML = `
      <div>
        <h1 class="hub-title">All Drafts &amp; Boards</h1>
        <p class="hub-subtitle">Unified across ${this.projects.length} ${this.projects.length === 1 ? 'project' : 'projects'} — locate, review, move, or clean up drafts from any conversation</p>
      </div>

      <div class="drafts-toolbar">
        <div class="status-tabs" role="group" aria-label="Filter by status">
          <button type="button" class="hub-chip" data-draft-status="all" data-active="${this.draftStatusFilter === 'all'}">All ${counts.all}</button>
          <button type="button" class="hub-chip" data-draft-status="draft" data-active="${this.draftStatusFilter === 'draft'}"><span class="hub-dot hub-dot--draft"></span>Draft ${counts.draft}</button>
          <button type="button" class="hub-chip" data-draft-status="in-review" data-active="${this.draftStatusFilter === 'in-review'}"><span class="hub-dot hub-dot--review"></span>In Review ${counts['in-review']}</button>
          <button type="button" class="hub-chip" data-draft-status="approved" data-active="${this.draftStatusFilter === 'approved'}"><span class="hub-dot hub-dot--approved"></span>Approved ${counts.approved}</button>
        </div>
        <div class="drafts-select-group">
          <select id="hub-drafts-project-filter" class="hub-select" aria-label="Filter by project">${projectOptionsHtml}</select>
          <select id="hub-drafts-platform-filter" class="hub-select" aria-label="Filter by platform">${platformOptionsHtml}</select>
          <select id="hub-drafts-sort" class="hub-select" aria-label="Sort drafts">
            <option value="updated"${this.draftSort === 'updated' ? ' selected' : ''}>Sort: Last edited</option>
            <option value="name"${this.draftSort === 'name' ? ' selected' : ''}>Sort: Name A–Z</option>
            <option value="project"${this.draftSort === 'project' ? ' selected' : ''}>Sort: Project</option>
          </select>
        </div>
      </div>

      ${gridHtml}
    `;

    // Wire status tabs
    main.querySelectorAll<HTMLButtonElement>('[data-draft-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.draftStatusFilter = (btn.dataset.draftStatus as HubDraftStatusFilter) ?? 'all';
        void this.refreshDraftsOnly().then(() => this.renderBody());
      });
    });

    main.querySelector<HTMLSelectElement>('#hub-drafts-project-filter')?.addEventListener('change', (ev) => {
      this.draftProjectFilter = (ev.target as HTMLSelectElement).value;
      void this.refreshDraftsOnly().then(() => this.renderBody());
    });
    main.querySelector<HTMLSelectElement>('#hub-drafts-platform-filter')?.addEventListener('change', (ev) => {
      this.draftPlatformFilter = (ev.target as HTMLSelectElement).value;
      void this.refreshDraftsOnly().then(() => this.renderBody());
    });
    main.querySelector<HTMLSelectElement>('#hub-drafts-sort')?.addEventListener('change', (ev) => {
      this.draftSort = (ev.target as HTMLSelectElement).value as HubDraftSortMode;
      this.renderBody();
    });

    // Wire draft card selection & open-in-canvas
    main.querySelectorAll<HTMLElement>('.draft-card').forEach((card) => {
      const key = card.dataset.draftKey ?? '';
      const draft = rawDrafts.find((d) => draftKey(d) === key);
      if (!draft) return;

      const toggleSelect = () => {
        if (this.selectedDraftKeys.has(key)) this.selectedDraftKeys.delete(key);
        else this.selectedDraftKeys.add(key);
        card.dataset.selected = String(this.selectedDraftKeys.has(key));
        this.syncBulkDock();
      };

      card.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest('.draft-name-btn')) return;
        toggleSelect();
      });

      card.addEventListener('dblclick', () => {
        void this.openDraftInCanvas(draft);
      });

      card.querySelector<HTMLButtonElement>('.draft-name-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void this.openDraftInCanvas(draft);
      });
    });
  }

  private renderDraftCardHtml(draft: HubDraftItem): string {
    const key = draftKey(draft);
    const selected = this.selectedDraftKeys.has(key);
    const light = isLightHexOrRgb(draft.dominantBg);
    const phone = isPhoneGeometry(draft.platform, draft.w, draft.h);
    const status = normalizeDraftStatus(draft.status);
    const dotClass =
      status === 'in-review'
        ? 'hub-dot--review'
        : status === 'approved'
          ? 'hub-dot--approved'
          : status === 'archived'
            ? 'hub-dot--archived'
            : 'hub-dot--draft';

    const phoneAspect = draft.w > 0 && draft.h > 0 ? draft.w / draft.h : 0.46;
    const draftPhoneH = 136;
    const draftPhoneW = Math.max(62, Math.min(92, Math.round(draftPhoneH * phoneAspect)));
    const thumbMini = phone
      ? `<div class="hub-preview-slot hub-preview-slot--draft-phone ${light ? 'hub-preview-slot--light' : ''}"
              style="width:${draftPhoneW}px;height:${draftPhoneH}px;"
              data-preview-slot="true"
              data-preview-variant="phone"
              data-preview-root="${escapeHtmlAttr(draft.projectRoot)}"
              data-preview-board="${escapeHtmlAttr(draft.boardId)}"
              data-preview-hash="${escapeHtmlAttr(draft.contentHash ?? '')}"
              data-preview-w="${draft.w}"
              data-preview-h="${draft.h}"
              data-preview-platform="${escapeHtmlAttr(draft.platform)}"
              aria-hidden="true">
           <div class="t-phone ${light ? 't-phone--light' : ''}"><div class="t-bar ${light ? 't-bar--dark' : ''}"></div><div class="t-box ${light ? 't-box--light' : ''}"></div><div class="t-box ${light ? 't-box--light' : ''}"></div></div>
         </div>`
      : `<div class="hub-preview-slot hub-preview-slot--draft-desktop ${light ? 'hub-preview-slot--light' : ''}"
              data-preview-slot="true"
              data-preview-variant="desktop"
              data-preview-root="${escapeHtmlAttr(draft.projectRoot)}"
              data-preview-board="${escapeHtmlAttr(draft.boardId)}"
              data-preview-hash="${escapeHtmlAttr(draft.contentHash ?? '')}"
              data-preview-w="${draft.w}"
              data-preview-h="${draft.h}"
              data-preview-platform="${escapeHtmlAttr(draft.platform)}"
              aria-hidden="true">
           <div class="t-desktop ${light ? 't-desktop--paper' : ''}"><div class="t-bar ${light ? 't-bar--dark' : ''}"></div><div class="t-row"><div class="t-box ${light ? 't-box--light' : ''}"></div><div class="t-box ${light ? 't-box--light' : ''}"></div><div class="t-box ${light ? 't-box--light' : ''}"></div></div></div>
         </div>`;

    const metaRight = `${formatPlatformLabel(draft.platform, false) || 'Board'} · ${formatRelativeTime(draft.updatedAt)}`;

    return `
      <article class="draft-card" data-draft-key="${escapeHtmlAttr(key)}" data-status="${status}" data-selected="${selected}">
        <div class="draft-thumb ${light ? 'draft-thumb--light' : ''}">
          <span class="draft-check" role="checkbox" aria-checked="${selected}" aria-label="Select ${escapeHtmlAttr(draft.label)}">
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 6.2L5 8.7L9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
          <span class="draft-proj-label" title="${escapeHtmlAttr(draft.projectTitle)}">${escapeHtml(draft.projectTitle)}</span>
          ${thumbMini}
        </div>
        <div class="draft-body">
          <button type="button" class="draft-name-btn" title="Open ${escapeHtmlAttr(draft.label)} in Canvas">${escapeHtml(draft.label)}</button>
          <div class="draft-foot">
            <span class="draft-status-text"><span class="hub-dot ${dotClass}"></span>${escapeHtml(formatStatusLabel(status))}</span>
            <span>${escapeHtml(metaRight)}</span>
          </div>
        </div>
      </article>
    `;
  }

  // --------------------------------------------------------------------------
  // Modals (+ New Project, Rename, Move, Delete Confirm)
  // --------------------------------------------------------------------------

  private renderModal(): void {
    const backdrop = this.root.querySelector<HTMLElement>('#hub-modal-backdrop');
    if (!backdrop) return;
    if (!this.modal) {
      backdrop.dataset.open = 'false';
      backdrop.replaceChildren();
      return;
    }

    backdrop.dataset.open = 'true';
    const state = this.modal;

    if (state.kind === 'new-project') {
      const current = state.intent.mode && this.projects.find(p => !p.archived && p.rootPath === this.host.getCurrentWorkspaceRoot());
      const agOptionsHtml = [
        `<option value=""${!state.linkedWorkspacePath ? ' selected' : ''}>None (Unlinked Draft)</option>`,
        ...this.antigravityProjects.map(
          (ag) =>
            `<option value="${escapeHtmlAttr(ag.workspacePath)}"${state.linkedWorkspacePath === ag.workspacePath ? ' selected' : ''}>⎇ ${escapeHtml(ag.name)}${ag.workspacePath === this.currentAntigravityWorkspace ? ' (Current Project)' : ''}</option>`,
        ),
      ].join('');

      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Create Design Project">
          <h2 class="hub-modal-title">${state.intent.mode ? 'Game &amp; CG Designer' : 'New Design Project'}</h2>
          ${state.intent.mode ? `
          <label class="hub-modal-field">
            <span>Workflow</span>
            <select id="hub-cg-mode" class="hub-modal-input" ${state.busy ? 'disabled' : ''}>
              ${Object.entries(cgModes).map(([id, label]) =>
                `<option value="${id}" ${id === state.intent.mode ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          ${current ? `<button type="button" class="hub-ghost-btn" id="hub-cg-current" ${state.busy ? 'disabled' : ''}>Continue in ${escapeHtml(current.title)}</button>` : ''}` : ''}
          <label class="hub-modal-field">
            <span>${state.intent.mode ? 'New project name' : 'Project name'}</span>
            <input id="hub-new-proj-name" class="hub-modal-input" type="text" placeholder="${state.intent.mode ? 'e.g. Forest at dusk' : 'e.g. Billing Console Redesign'}" value="${escapeHtmlAttr(state.name)}" />
          </label>
          ${
            this.antigravityProjects.length > 0
              ? `<label class="hub-modal-field">
                  <span>Bind to Antigravity project</span>
                  <select id="hub-new-proj-ag" class="hub-modal-input">${agOptionsHtml}</select>
                </label>`
              : ''
          }
          <div class="hub-modal-field">
            <span>Storage location</span>
            <div class="hub-filters" role="group" aria-label="Storage location">
              <button type="button" class="hub-chip" data-new-storage="standalone" data-active="${state.storage === 'standalone'}">Local Managed (Zero Git Noise)</button>
              <button type="button" class="hub-chip" data-new-storage="repo" data-active="${state.storage === 'repo'}">Store in Repo .design/</button>
            </div>
          </div>
          <div class="hub-modal-field" ${state.intent.mode ? 'hidden' : ''}>
            <span>Primary platform (optional)</span>
            <div class="hub-filters" role="group" aria-label="Platform">
              <button type="button" class="hub-chip" data-new-plat="" data-active="${state.platform === ''}">Auto</button>
              <button type="button" class="hub-chip" data-new-plat="web" data-active="${state.platform === 'web'}">Web</button>
              <button type="button" class="hub-chip" data-new-plat="ios" data-active="${state.platform === 'ios'}">iOS</button>
              <button type="button" class="hub-chip" data-new-plat="macos" data-active="${state.platform === 'macos'}">macOS</button>
              <button type="button" class="hub-chip" data-new-plat="deck" data-active="${state.platform === 'deck'}">Slide</button>
            </div>
          </div>
          <div class="hub-modal-field">
            <label class="banana-mode">
              <input type="checkbox" id="hub-new-banana" aria-describedby="hub-banana-hint" ${state.intent.banana ? 'checked' : ''} ${state.busy ? 'disabled' : ''} />
              Banana Design
            </label>
            <span id="hub-banana-hint">${state.intent.mode ? 'Open Ask to describe your scene. Check Banana for online concept art when you send your brief.' : 'Open Ask to describe your first two concepts. Online generation starts only when you send a brief.'}</span>
          </div>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-primary-btn" id="hub-modal-submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Creating…' : 'Create &amp; Open'}</button>
          </div>
        </div>
      `;

      const nameInput = backdrop.querySelector<HTMLInputElement>('#hub-new-proj-name');
      const picker = backdrop.querySelector<HTMLSelectElement>('#hub-cg-mode');
      picker?.addEventListener('change', () => {
        state.intent.mode = cgMode(picker.value) ?? state.intent.mode;
      });
      backdrop.querySelector('#hub-cg-current')?.addEventListener('click', () => {
        if (!state.intent.mode || !current || state.busy || this.host.getCurrentWorkspaceRoot() !== current.rootPath) return;
        this.close();
        this.host.onOpenDesign(state.intent);
      });
      const agSelect = backdrop.querySelector<HTMLSelectElement>('#hub-new-proj-ag');
      agSelect?.addEventListener('change', () => {
        if (this.modal?.kind === 'new-project') {
          this.modal.linkedWorkspacePath = agSelect.value;
        }
      });
      const banana = backdrop.querySelector<HTMLInputElement>('#hub-new-banana');
      banana?.addEventListener('change', () => {
        state.intent.banana = banana.checked;
      });
      nameInput?.focus();
      nameInput?.addEventListener('input', () => {
        if (this.modal?.kind === 'new-project') this.modal.name = nameInput.value;
      });
      nameInput?.addEventListener('keydown', (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void this.submitNewProjectModal();
        }
      });

      backdrop.querySelectorAll<HTMLButtonElement>('[data-new-storage]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.modal?.kind !== 'new-project') return;
          this.modal.storage = btn.dataset.newStorage === 'repo' ? 'repo' : 'standalone';
          this.renderModal();
        });
      });

      backdrop.querySelectorAll<HTMLButtonElement>('[data-new-plat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.modal?.kind !== 'new-project') return;
          this.modal.platform = btn.dataset.newPlat ?? '';
          this.renderModal();
        });
      });

      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', () => {
        void this.submitNewProjectModal();
      });
      return;
    }

    if (state.kind === 'link-project') {
      const listHtml =
        this.antigravityProjects.length > 0
          ? `<div class="hub-ag-picker-list">${this.antigravityProjects
              .map(
                (ag) => `
                  <button type="button" class="hub-ag-picker-row" data-ag-ws="${escapeHtmlAttr(ag.workspacePath)}" data-active="${state.workspacePath === ag.workspacePath && !state.customPath.trim()}">
                    <span class="hub-ag-picker-main">
                      <span class="hub-ag-picker-name">⎇ ${escapeHtml(ag.name)}</span>
                      <span class="hub-ag-picker-path" title="${escapeHtmlAttr(ag.workspacePath)}">${escapeHtml(formatCompactPath(ag.workspacePath))}</span>
                    </span>
                    <span class="hub-ag-picker-count">${ag.linkedDesignCount} ${ag.linkedDesignCount === 1 ? 'board set' : 'board sets'}</span>
                  </button>
                `,
              )
              .join('')}</div>`
          : `<p class="hub-modal-desc">Open a conversation in any Antigravity project once to auto-discover it here, or paste a local project folder path below.</p>`;

      const effectiveTarget = state.customPath.trim() || state.workspacePath.trim();
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Link to Antigravity Project">
          <h2 class="hub-modal-title">Link "${escapeHtml(state.project.title)}"</h2>
          <p class="hub-modal-desc">In-place binding — your files stay where they are without writing <code>.design/</code> into Git.</p>
          ${listHtml}
          <label class="hub-modal-field">
            <span>Or enter workspace folder path</span>
            <input id="hub-link-custom-path" class="hub-modal-input" type="text" placeholder="/path/to/your-project" value="${escapeHtmlAttr(state.customPath)}" />
          </label>
          <label class="hub-toggle-row">
            <input type="checkbox" id="hub-link-set-default" ${state.setAsDefault ? 'checked' : ''} ${state.busy ? 'disabled' : ''} />
            <span>Set as default canvas for <code>/design</code> in this project</span>
          </label>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-primary-btn" id="hub-modal-submit" ${state.busy || !effectiveTarget ? 'disabled' : ''}>${state.busy ? 'Linking…' : 'Save Link'}</button>
          </div>
        </div>
      `;

      backdrop.querySelectorAll<HTMLButtonElement>('[data-ag-ws]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.modal?.kind !== 'link-project') return;
          this.modal.workspacePath = btn.dataset.agWs ?? '';
          this.modal.customPath = '';
          this.renderModal();
        });
      });
      const customInput = backdrop.querySelector<HTMLInputElement>('#hub-link-custom-path');
      customInput?.addEventListener('input', () => {
        if (this.modal?.kind === 'link-project') {
          this.modal.customPath = customInput.value;
          const submitBtn = backdrop.querySelector<HTMLButtonElement>('#hub-modal-submit');
          if (submitBtn) submitBtn.disabled = Boolean(this.modal.busy || !(this.modal.customPath.trim() || this.modal.workspacePath.trim()));
        }
      });
      const defToggle = backdrop.querySelector<HTMLInputElement>('#hub-link-set-default');
      defToggle?.addEventListener('change', () => {
        if (this.modal?.kind === 'link-project') this.modal.setAsDefault = defToggle.checked;
      });
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', async () => {
        if (this.modal?.kind !== 'link-project' || this.modal.busy) return;
        const targetWs = this.modal.customPath.trim() || this.modal.workspacePath.trim();
        if (!targetWs) return;
        this.modal.busy = true;
        this.renderModal();
        const ok = await this.runLinkProject({
          action: 'link',
          designProjectRoot: this.modal.project.rootPath,
          workspacePath: targetWs,
          setAsDefault: this.modal.setAsDefault,
        });
        if (ok) {
          this.modal = null;
          this.renderModal();
        } else if (this.modal?.kind === 'link-project') {
          this.modal.busy = false;
          this.renderModal();
        }
      });
      return;
    }

    if (state.kind === 'rename-project') {
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Rename Project">
          <h2 class="hub-modal-title">Rename Project</h2>
          <label class="hub-modal-field">
            <span>New project title</span>
            <input id="hub-rename-input" class="hub-modal-input" type="text" value="${escapeHtmlAttr(state.title)}" />
          </label>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-primary-btn" id="hub-modal-submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Saving…' : 'Save Name'}</button>
          </div>
        </div>
      `;
      const input = backdrop.querySelector<HTMLInputElement>('#hub-rename-input');
      input?.focus();
      input?.select();
      input?.addEventListener('input', () => {
        if (this.modal?.kind === 'rename-project') this.modal.title = input.value;
      });
      const submit = async () => {
        if (this.modal?.kind !== 'rename-project' || this.modal.busy) return;
        const nextTitle = this.modal.title.trim();
        if (!nextTitle) return;
        this.modal.busy = true;
        this.renderModal();
        await this.runManageProject(this.modal.project.rootPath, 'rename', nextTitle);
        this.modal = null;
        this.renderModal();
      };
      input?.addEventListener('keydown', (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          void submit();
        }
      });
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', () => void submit());
      return;
    }

    if (state.kind === 'delete-project') {
      const desc =
        state.project.source === 'repo'
          ? `This removes "${escapeHtml(state.project.title)}" from Design Studio. Your repository files and <code>.design</code> directory stay untouched on disk.`
          : `This permanently deletes the standalone workspace and its ${state.project.boardCount} ${state.project.boardCount === 1 ? 'board' : 'boards'}. This action cannot be undone.`;
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Delete Project">
          <h2 class="hub-modal-title">Delete "${escapeHtml(state.project.title)}"?</h2>
          <p class="hub-modal-desc">${desc}</p>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-ghost-btn hub-ghost-btn--danger" id="hub-modal-submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Deleting…' : 'Delete Project'}</button>
          </div>
        </div>
      `;
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', async () => {
        if (this.modal?.kind !== 'delete-project' || this.modal.busy) return;
        this.modal.busy = true;
        this.renderModal();
        await this.runManageProject(this.modal.project.rootPath, 'delete');
        this.modal = null;
        this.renderModal();
      });
      return;
    }

    if (state.kind === 'delete-projects') {
      const repoCount = state.projects.filter((p) => p.source === 'repo').length;
      const standaloneCount = state.projects.length - repoCount;
      const detail =
        repoCount > 0 && standaloneCount > 0
          ? `${standaloneCount} standalone ${standaloneCount === 1 ? 'workspace' : 'workspaces'} will be deleted from disk. ${repoCount} Code Repo ${repoCount === 1 ? 'project' : 'projects'} will only be removed from Design Studio (repository files stay untouched).`
          : repoCount > 0
            ? `These Code Repo projects will be removed from Design Studio only. Your repository files stay untouched.`
            : `These ${standaloneCount} standalone ${standaloneCount === 1 ? 'workspace' : 'workspaces'} and their artboards will be permanently deleted.`;
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Delete Selected Projects">
          <h2 class="hub-modal-title">Delete ${state.projects.length} selected ${state.projects.length === 1 ? 'project' : 'projects'}?</h2>
          <p class="hub-modal-desc">${detail}</p>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-ghost-btn hub-ghost-btn--danger" id="hub-modal-submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Deleting…' : 'Delete Projects'}</button>
          </div>
        </div>
      `;
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', async () => {
        if (this.modal?.kind !== 'delete-projects' || this.modal.busy) return;
        this.modal.busy = true;
        this.renderModal();
        await this.executeBulkProjectAction('delete', this.modal.projects);
        this.modal = null;
        this.renderModal();
      });
      return;
    }

    if (state.kind === 'move-drafts') {
      const targets = this.projects.filter((p) => !p.archived);
      const listHtml = targets
        .map(
          (p) => `
            <button type="button" class="hub-chip" style="justify-content:space-between;height:36px;width:100%;" data-move-target="${escapeHtmlAttr(p.rootPath)}" data-active="${state.targetProjectRoot === p.rootPath}">
              <span>${escapeHtml(p.title)}</span>
              <span style="font-size:11px;opacity:0.7;">${p.boardCount} boards</span>
            </button>
          `,
        )
        .join('');
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Move Drafts to Project">
          <h2 class="hub-modal-title">Move ${state.items.length} ${state.items.length === 1 ? 'draft' : 'drafts'} to…</h2>
          <div class="hub-modal-list">${listHtml}</div>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-primary-btn" id="hub-modal-submit" ${state.busy || !state.targetProjectRoot ? 'disabled' : ''}>${state.busy ? 'Moving…' : 'Move Here'}</button>
          </div>
        </div>
      `;
      backdrop.querySelectorAll<HTMLButtonElement>('[data-move-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (this.modal?.kind !== 'move-drafts') return;
          this.modal.targetProjectRoot = btn.dataset.moveTarget ?? '';
          this.renderModal();
        });
      });
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', async () => {
        if (this.modal?.kind !== 'move-drafts' || this.modal.busy || !this.modal.targetProjectRoot) return;
        this.modal.busy = true;
        this.renderModal();
        await this.executeBulkRpc('move', this.modal.items, this.modal.targetProjectRoot);
        this.modal = null;
        this.renderModal();
      });
      return;
    }

    if (state.kind === 'delete-drafts') {
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Delete Selected Drafts">
          <h2 class="hub-modal-title">Delete ${state.items.length} selected ${state.items.length === 1 ? 'draft' : 'drafts'}?</h2>
          <p class="hub-modal-desc">Selected boards will be permanently removed from their projects.</p>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Cancel</button>
            <button type="button" class="hub-ghost-btn hub-ghost-btn--danger" id="hub-modal-submit" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Deleting…' : 'Delete'}</button>
          </div>
        </div>
      `;
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-modal-submit')?.addEventListener('click', async () => {
        if (this.modal?.kind !== 'delete-drafts' || this.modal.busy) return;
        this.modal.busy = true;
        this.renderModal();
        await this.executeBulkRpc('delete', this.modal.items);
        this.modal = null;
        this.renderModal();
      });
      return;
    }

    if (state.kind === 'start-chat-fallback') {
      backdrop.innerHTML = `
        <div class="hub-modal-card" role="dialog" aria-modal="true" aria-label="Start Chat">
          <h2 class="hub-modal-title">Continue "${escapeHtml(state.project.title)}" in Chat</h2>
          <p class="hub-modal-desc">Bound as the active design project. Standalone Design Studio has no linked chat tab — copy this prompt into any Antigravity chat, or run <code>/design</code> in a chat to open the live side pane.</p>
          <label class="hub-modal-field">
            <span>Ready-to-paste prompt</span>
            <textarea id="hub-start-chat-prompt" class="hub-modal-textarea" rows="3" readonly>${escapeHtml(state.prompt)}</textarea>
          </label>
          <div class="hub-modal-footer">
            <button type="button" class="hub-ghost-btn" id="hub-modal-cancel">Close</button>
            <button type="button" class="hub-ghost-btn" id="hub-start-chat-open-canvas">Open Canvas →</button>
            <button type="button" class="hub-primary-btn" id="hub-start-chat-copy">${state.copied ? 'Copied ✓' : 'Copy Prompt'}</button>
          </div>
        </div>
      `;
      const promptEl = backdrop.querySelector<HTMLTextAreaElement>('#hub-start-chat-prompt');
      const copyBtn = backdrop.querySelector<HTMLButtonElement>('#hub-start-chat-copy');
      promptEl?.focus();
      promptEl?.select();
      backdrop.querySelector('#hub-modal-cancel')?.addEventListener('click', () => {
        this.modal = null;
        this.renderModal();
      });
      backdrop.querySelector('#hub-start-chat-open-canvas')?.addEventListener('click', () => {
        const proj = state.project;
        this.modal = null;
        this.renderModal();
        void this.openProjectAndClose(proj);
      });
      copyBtn?.addEventListener('click', () => {
        const text = promptEl?.value || state.prompt;
        void copyTextToClipboard(text).then((ok) => {
          if (this.modal?.kind === 'start-chat-fallback') {
            this.modal.copied = ok;
          }
          if (copyBtn) copyBtn.textContent = ok ? 'Copied ✓' : 'Select & ⌘C';
          if (ok) {
            this.host.onShowToast('Prompt copied — paste into any Antigravity chat', 3200);
          } else {
            promptEl?.focus();
            promptEl?.select();
          }
        });
      });
    }
  }

  // --------------------------------------------------------------------------
  // Action Handlers
  // --------------------------------------------------------------------------

  private async handleStartChat(proj: HubProjectItem): Promise<void> {
    if (this.startingChatRoot) return;
    this.startingChatRoot = proj.rootPath;
    const btn = this.root.querySelector<HTMLButtonElement>('#hub-bound-start-chat');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Opening…';
    }
    try {
      const res = await this.host.onStartChatForProject(proj);
      this.activeProjectRoot = proj.rootPath;
      if (res && res.status === 'fallback') {
        this.modal = {
          kind: 'start-chat-fallback',
          project: proj,
          prompt: res.prompt,
          copied: Boolean(res.copied),
          reason: res.reason,
        };
        this.renderModal();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start chat';
      this.host.onShowToast(msg, 3600);
    } finally {
      this.startingChatRoot = null;
      const curBtn = this.root.querySelector<HTMLButtonElement>('#hub-bound-start-chat');
      if (curBtn) {
        curBtn.disabled = false;
        curBtn.textContent = this.getStartChatButtonLabel();
      }
    }
  }

  private async openProjectAndClose(proj: HubProjectItem, focusBoardId?: string): Promise<void> {
    this.activeProjectRoot = proj.rootPath;
    this.close();
    await this.host.onOpenProjectCanvas(proj, focusBoardId);
  }

  private async openDraftInCanvas(draft: HubDraftItem): Promise<void> {
    const existing = this.projects.find((p) => p.rootPath === draft.projectRoot);
    const targetProject: HubProjectItem = existing ?? {
      slug: draft.projectSlug,
      title: draft.projectTitle,
      rootPath: draft.projectRoot,
      source: draft.projectSource,
      boardCount: 1,
      draftCount: 1,
      inReviewCount: 0,
      approvedCount: 0,
      platforms: [draft.platform],
      previewBoards: [],
    };
    await this.openProjectAndClose(targetProject, draft.boardId);
  }

  private async bindProject(proj: HubProjectItem): Promise<void> {
    this.activeProjectRoot = proj.rootPath;
    await this.host.onBindProjectToChat(proj);
    this.renderBody();
  }

  private async submitNewProjectModal(): Promise<void> {
    if (this.modal?.kind !== 'new-project' || this.modal.busy) return;
    const name = this.modal.name.trim();
    if (!name) {
      this.host.onShowToast('Enter a project name first');
      this.root.querySelector<HTMLInputElement>('#hub-new-proj-name')?.focus();
      return;
    }
    const creating = this.modal;
    this.modal.busy = true;
    this.renderModal();
    const res = await this.host.onCreateProject({
      name,
      storage: this.modal.storage,
      ...(this.modal.linkedWorkspacePath ? { linkedWorkspacePath: this.modal.linkedWorkspacePath, setAsDefault: true } : {}),
      ...(this.modal.platform ? { platform: this.modal.platform } : {}),
    });
    if (res.ok) {
      if (this.modal !== creating) return;
      this.modal = null;
      this.close();
      if (creating.intent.mode || creating.intent.banana) this.host.onOpenDesign(creating.intent);
    } else {
      if (this.modal?.kind === 'new-project') {
        this.modal.busy = false;
        this.renderModal();
      }
      this.host.onShowToast(res.error || 'Could not create project');
    }
  }

  private async runLinkProject(params: {
    action: 'link' | 'unlink' | 'set-default';
    designProjectRoot: string;
    workspacePath?: string;
    setAsDefault?: boolean;
  }): Promise<boolean> {
    if (!this.host.onLinkProject) return false;
    const res = await this.host.onLinkProject(params);
    if (!res.ok) {
      this.host.onShowToast(res.error || 'Could not update project link');
      return false;
    }
    const msg =
      params.action === 'unlink'
        ? 'Unlinked from Antigravity project'
        : params.action === 'set-default'
          ? 'Updated default /design project'
          : 'Linked to Antigravity project';
    this.host.onShowToast(msg, 2600);
    await this.refreshData();
    return true;
  }

  private async runManageProject(
    workspaceRoot: string,
    action: 'rename' | 'archive' | 'unarchive' | 'delete',
    title?: string,
  ): Promise<void> {
    const res = await this.host.onManageProject({ workspaceRoot, action, title });
    if (!res.ok) {
      this.host.onShowToast(res.error || `Failed to ${action} project`);
      return;
    }
    const label =
      action === 'rename'
        ? `Renamed to "${title}"`
        : action === 'archive'
          ? 'Project archived'
          : action === 'unarchive'
            ? 'Project restored'
            : 'Project deleted';
    this.host.onShowToast(label);
    await this.refreshData();
  }

  private getSelectedProjects(): HubProjectItem[] {
    return this.projects.filter((p) => this.selectedProjectRoots.has(p.rootPath));
  }

  private async handleProjectBulkAction(action: string): Promise<void> {
    if (action === 'clear') {
      this.selectedProjectRoots.clear();
      this.renderBody();
      return;
    }
    if (action === 'select-all') {
      for (const p of this.getFilteredSortedProjects()) {
        this.selectedProjectRoots.add(p.rootPath);
      }
      this.renderBody();
      return;
    }
    const items = this.getSelectedProjects();
    if (items.length === 0) return;

    if (action === 'delete') {
      this.modal = { kind: 'delete-projects', projects: items };
      this.renderModal();
      return;
    }
    if (action === 'archive' || action === 'unarchive') {
      await this.executeBulkProjectAction(action, items);
    }
  }

  private async executeBulkProjectAction(
    action: 'archive' | 'unarchive' | 'delete',
    items: HubProjectItem[],
  ): Promise<void> {
    let okCount = 0;
    let firstError: string | undefined;
    for (const proj of items) {
      const res = await this.host.onManageProject({
        workspaceRoot: proj.rootPath,
        action,
      });
      if (res.ok) {
        okCount += 1;
        this.selectedProjectRoots.delete(proj.rootPath);
      } else if (!firstError) {
        firstError = res.error;
      }
    }
    if (okCount === 0) {
      this.host.onShowToast(firstError || `Failed to ${action} projects`);
      return;
    }
    const verb =
      action === 'archive' ? 'Archived' : action === 'unarchive' ? 'Restored' : 'Deleted';
    this.host.onShowToast(`${verb} ${okCount} ${okCount === 1 ? 'project' : 'projects'}`);
    await this.refreshData();
  }

  private getSelectedDraftItems(): HubDraftItem[] {
    return this.draftsPayload.drafts.filter((d) => this.selectedDraftKeys.has(draftKey(d)));
  }

  private async handleBulkAction(action: string): Promise<void> {
    if (action === 'clear') {
      this.selectedDraftKeys.clear();
      this.renderBody();
      return;
    }
    const items = this.getSelectedDraftItems();
    if (items.length === 0) return;

    if (action === 'open') {
      await this.openDraftInCanvas(items[0]!);
      return;
    }
    if (action === 'move') {
      const firstOther = this.projects.find((p) => !p.archived && p.rootPath !== items[0]!.projectRoot) ?? this.projects[0];
      this.modal = {
        kind: 'move-drafts',
        items,
        targetProjectRoot: firstOther?.rootPath ?? '',
      };
      this.renderModal();
      return;
    }
    if (action === 'delete') {
      this.modal = { kind: 'delete-drafts', items };
      this.renderModal();
      return;
    }
    if (action === 'approve' || action === 'archive') {
      await this.executeBulkRpc(action, items);
    }
  }

  private async executeBulkRpc(
    action: 'approve' | 'archive' | 'delete' | 'move',
    items: HubDraftItem[],
    targetProjectRoot?: string,
  ): Promise<void> {
    const res = await this.host.onBulkUpdateBoards({
      action,
      items: items.map((d) => ({ projectRoot: d.projectRoot, boardId: d.boardId })),
      ...(targetProjectRoot ? { targetProjectRoot } : {}),
    });
    if (!res.ok && (!res.updatedCount || res.updatedCount === 0)) {
      this.host.onShowToast(res.errors?.[0] || `Bulk ${action} failed`);
      return;
    }
    const n = res.updatedCount ?? items.length;
    this.selectedDraftKeys.clear();
    const verb =
      action === 'approve'
        ? 'Approved'
        : action === 'archive'
          ? 'Archived'
          : action === 'move'
            ? 'Moved'
            : 'Deleted';
    this.host.onShowToast(`${verb} ${n} ${n === 1 ? 'board' : 'boards'}`);
    await this.refreshData();
  }

  // --------------------------------------------------------------------------
  // Real UI Cover Preview Hydration (IntersectionObserver + LRU + Shadow DOM)
  // --------------------------------------------------------------------------

  private teardownPreviewObservers(): void {
    this.previewObserver?.disconnect();
    this.previewObserver = null;
    this.previewResizeObserver?.disconnect();
    this.previewResizeObserver = null;
  }

  private getCachedPreview(
    projectRoot: string,
    boardId: string,
    expectedHash?: string,
  ): HubBoardPreviewEntry | undefined {
    const key = previewItemKey(projectRoot, boardId);
    const hit = this.previewCache.get(key);
    if (!hit) return undefined;
    if (expectedHash && hit.contentHash && hit.contentHash !== expectedHash) {
      this.previewCache.delete(key);
      return undefined;
    }
    this.previewCache.delete(key);
    this.previewCache.set(key, hit);
    return hit;
  }

  private putCachedPreview(entry: HubBoardPreviewEntry): void {
    const key = previewItemKey(entry.projectRoot, entry.boardId);
    if (this.previewCache.has(key)) this.previewCache.delete(key);
    this.previewCache.set(key, entry);
    while (this.previewCache.size > HUB_PREVIEW_CACHE_LIMIT) {
      const oldest = this.previewCache.keys().next().value;
      if (oldest === undefined) break;
      this.previewCache.delete(oldest);
    }
  }

  private putProjectStyle(styleKey: string, bundle: HubProjectStyleBundle): void {
    if (this.projectStyleCache.has(styleKey)) this.projectStyleCache.delete(styleKey);
    this.projectStyleCache.set(styleKey, bundle);
    this.projectSheetCache.delete(styleKey);
    while (this.projectStyleCache.size > HUB_STYLE_CACHE_LIMIT) {
      const oldest = this.projectStyleCache.keys().next().value;
      if (oldest === undefined) break;
      this.projectStyleCache.delete(oldest);
      this.projectSheetCache.delete(oldest);
    }
  }

  private getProjectStyleSheets(
    styleKey: string,
  ): { tokens: CSSStyleSheet; pack: CSSStyleSheet; tweaks: CSSStyleSheet } | null {
    if (!this.previewBaseSheet) return null;
    if (this.projectSheetCache.has(styleKey)) {
      return this.projectSheetCache.get(styleKey) ?? null;
    }
    const bundle = this.projectStyleCache.get(styleKey);
    if (!bundle) return null;
    const tokens = createHubStyleSheet(bundle.tokensCss);
    const pack = createHubStyleSheet(bundle.packCss);
    const tweaks = createHubStyleSheet(bundle.tweaksCss);
    const pair = tokens && pack && tweaks ? { tokens, pack, tweaks } : null;
    this.projectSheetCache.set(styleKey, pair);
    return pair;
  }

  private hydratePreviewSlots(main: HTMLElement): void {
    const slots = Array.from(main.querySelectorAll<HTMLElement>('[data-preview-slot="true"]'));
    if (slots.length === 0) return;

    const uncachedSlots: HTMLElement[] = [];
    for (const slot of slots) {
      const projectRoot = slot.dataset.previewRoot ?? '';
      const boardId = slot.dataset.previewBoard ?? '';
      const expectedHash = slot.dataset.previewHash || undefined;
      if (!projectRoot || !boardId) continue;

      const cached = this.getCachedPreview(projectRoot, boardId, expectedHash);
      if (cached) {
        this.mountPreviewIntoSlot(slot, cached);
      } else {
        uncachedSlots.push(slot);
      }
    }

    if (typeof ResizeObserver === 'function') {
      this.previewResizeObserver = new ResizeObserver(() => {
        this.rescaleMountedLivePreviews(main);
      });
      this.previewResizeObserver.observe(main);
    }

    requestAnimationFrame(() => this.rescaleMountedLivePreviews(main));

    if (!this.host.onFetchHubPreviews || uncachedSlots.length === 0) return;

    const scrollRoot = this.root.querySelector<HTMLElement>('#hub-scroll');
    if (typeof IntersectionObserver === 'function') {
      this.previewObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target as HTMLElement;
            this.previewObserver?.unobserve(el);
            const projectRoot = el.dataset.previewRoot ?? '';
            const boardId = el.dataset.previewBoard ?? '';
            if (projectRoot && boardId) {
              this.enqueuePreviewFetch(projectRoot, boardId);
            }
          }
        },
        {
          root: scrollRoot ?? null,
          rootMargin: '260px 0px',
          threshold: 0.01,
        },
      );
      for (const slot of uncachedSlots) {
        this.previewObserver.observe(slot);
      }
    } else {
      for (const slot of uncachedSlots.slice(0, HUB_PREVIEW_BATCH_SIZE * 2)) {
        const projectRoot = slot.dataset.previewRoot ?? '';
        const boardId = slot.dataset.previewBoard ?? '';
        if (projectRoot && boardId) {
          this.enqueuePreviewFetch(projectRoot, boardId);
        }
      }
    }
  }

  private enqueuePreviewFetch(projectRoot: string, boardId: string): void {
    const key = previewItemKey(projectRoot, boardId);
    if (
      this.previewCache.has(key) ||
      this.inFlightPreviewKeys.has(key) ||
      this.pendingPreviewItems.has(key) ||
      this.failedPreviewKeys.has(key)
    ) {
      return;
    }
    this.pendingPreviewItems.set(key, { projectRoot, boardId });
    this.schedulePreviewFlush();
  }

  private schedulePreviewFlush(): void {
    if (this.previewFlushTimer !== null) return;
    this.previewFlushTimer = setTimeout(() => {
      this.previewFlushTimer = null;
      this.drainPreviewQueue();
    }, 24);
  }

  private drainPreviewQueue(): void {
    if (!this.openState || !this.host.onFetchHubPreviews) return;
    while (
      this.previewInFlightBatches < HUB_PREVIEW_MAX_IN_FLIGHT &&
      this.pendingPreviewItems.size > 0
    ) {
      const batch: Array<{ projectRoot: string; boardId: string }> = [];
      for (const [key, item] of this.pendingPreviewItems.entries()) {
        this.pendingPreviewItems.delete(key);
        if (this.previewCache.has(key) || this.inFlightPreviewKeys.has(key)) continue;
        this.inFlightPreviewKeys.add(key);
        batch.push(item);
        if (batch.length >= HUB_PREVIEW_BATCH_SIZE) break;
      }
      if (batch.length === 0) break;
      void this.runPreviewBatch(batch);
    }
  }

  private async runPreviewBatch(
    batch: Array<{ projectRoot: string; boardId: string }>,
  ): Promise<void> {
    const fetcher = this.host.onFetchHubPreviews;
    if (!fetcher) return;
    const epoch = this.previewRenderEpoch;
    this.previewInFlightBatches += 1;
    try {
      const res = await fetcher({
        items: batch,
        knownStyleKeys: Array.from(this.projectStyleCache.keys()),
      });

      if (res.projectStyles && typeof res.projectStyles === 'object') {
        for (const [styleKey, bundle] of Object.entries(res.projectStyles)) {
          if (bundle && typeof bundle === 'object') {
            this.putProjectStyle(styleKey, {
              tokensCss: typeof bundle.tokensCss === 'string' ? bundle.tokensCss : '',
              packCss: typeof bundle.packCss === 'string' ? bundle.packCss : '',
              tweaksCss: typeof bundle.tweaksCss === 'string' ? bundle.tweaksCss : '',
            });
          }
        }
      }

      const returnedKeys = new Set<string>();
      for (const entry of res.previews ?? []) {
        if (!entry?.projectRoot || !entry?.boardId) continue;
        const key = previewItemKey(entry.projectRoot, entry.boardId);
        returnedKeys.add(key);
        this.putCachedPreview(entry);
      }

      const remainingKeys = new Set<string>();
      for (const rem of res.remainingItems ?? []) {
        if (!rem?.projectRoot || !rem?.boardId) continue;
        const key = previewItemKey(rem.projectRoot, rem.boardId);
        remainingKeys.add(key);
        if (!this.previewCache.has(key)) {
          this.pendingPreviewItems.set(key, rem);
        }
      }

      for (const item of batch) {
        const key = previewItemKey(item.projectRoot, item.boardId);
        this.inFlightPreviewKeys.delete(key);
        if (!returnedKeys.has(key) && !remainingKeys.has(key)) {
          this.failedPreviewKeys.add(key);
        }
      }

      if (this.openState && epoch === this.previewRenderEpoch) {
        const main = this.root.querySelector<HTMLElement>('#hub-main');
        if (main) {
          for (const entry of res.previews ?? []) {
            this.applyPreviewToMatchingSlots(main, entry);
          }
          requestAnimationFrame(() => this.rescaleMountedLivePreviews(main));
        }
      }
    } catch {
      for (const item of batch) {
        const key = previewItemKey(item.projectRoot, item.boardId);
        this.inFlightPreviewKeys.delete(key);
        this.failedPreviewKeys.add(key);
      }
    } finally {
      this.previewInFlightBatches = Math.max(0, this.previewInFlightBatches - 1);
      if (this.pendingPreviewItems.size > 0 && this.openState) {
        this.schedulePreviewFlush();
      }
    }
  }

  private applyPreviewToMatchingSlots(main: HTMLElement, entry: HubBoardPreviewEntry): void {
    const slots = main.querySelectorAll<HTMLElement>('[data-preview-slot="true"]');
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!slot) continue;
      if (slot.dataset.previewRoot !== entry.projectRoot) continue;
      if (slot.dataset.previewBoard !== entry.boardId) continue;
      this.mountPreviewIntoSlot(slot, entry);
    }
  }

  private mountPreviewIntoSlot(slot: HTMLElement, entry: HubBoardPreviewEntry): void {
    if (
      slot.dataset.previewLoaded === 'true' &&
      slot.dataset.previewMountedHash === entry.contentHash
    ) {
      this.updateSlotLiveScale(slot);
      return;
    }

    const variant = slot.dataset.previewVariant === 'phone' ? 'phone' : 'desktop';
    const platform = (entry.platform || slot.dataset.previewPlatform || 'web').toLowerCase();
    const shouldContain =
      platform === 'deck' || platform === '3d' || platform === 'motion';

    slot.replaceChildren();
    slot.dataset.previewLoaded = 'true';
    slot.dataset.previewMountedHash = entry.contentHash;
    slot.dataset.previewKind = entry.kind;

    if (entry.kind === 'image' && entry.dataUri) {
      slot.dataset.previewFramed = 'false';
      const img = document.createElement('img');
      img.className = `hub-preview-img ${shouldContain ? 'hub-preview-img--contain' : 'hub-preview-img--cover'}`;
      img.src = entry.dataUri;
      img.alt = '';
      img.decoding = 'async';
      img.loading = 'eager';
      slot.appendChild(img);
      if (entry.dominantBg) {
        this.syncStageBackdropPolarity(slot, isLightHexOrRgb(entry.dominantBg));
      }
      return;
    }

    if (entry.kind === 'dom' && typeof entry.html === 'string') {
      const boardW = Math.max(160, Number(entry.w) || Number(slot.dataset.previewW) || 1280);
      const boardH = Math.max(160, Number(entry.h) || Number(slot.dataset.previewH) || 800);
      const isDeviceFramed = /<ag-(?:ios|android|miniprogram|window)-frame\b/i.test(entry.html);
      const naturalSurfaceMode = resolveBoardSurfaceMode(
        { dominantBg: entry.dominantBg },
        entry.html,
        null,
      );
      slot.dataset.previewFramed = isDeviceFramed ? 'true' : 'false';
      this.syncStageBackdropPolarity(slot, naturalSurfaceMode === 'light');

      const viewport = document.createElement('div');
      viewport.className = 'hub-live-viewport';
      viewport.dataset.boardW = String(boardW);
      viewport.dataset.boardH = String(boardH);
      viewport.dataset.fitMode = shouldContain ? 'contain' : variant === 'phone' ? 'phone' : 'desktop';

      const hostEl = document.createElement('div');
      hostEl.className = 'hub-live-host';
      hostEl.setAttribute('data-surface-mode', naturalSurfaceMode);
      hostEl.style.width = `${boardW}px`;
      hostEl.style.height = `${boardH}px`;
      if (!isDeviceFramed) {
        hostEl.style.background =
          entry.dominantBg || (naturalSurfaceMode === 'dark' ? '#141417' : '#FFFFFF');
      }

      const shadow = hostEl.attachShadow({ mode: 'open' });
      const styleBundle = entry.styleKey ? this.projectStyleCache.get(entry.styleKey) : undefined;
      const wrappedBoardCss = entry.css ? `@layer board {\n${entry.css}\n}` : '';

      let usedAdopted = false;
      if (this.previewBaseSheet && 'adoptedStyleSheets' in shadow) {
        try {
          const shared = entry.styleKey ? this.getProjectStyleSheets(entry.styleKey) : null;
          const boardSheet = createHubStyleSheet(wrappedBoardCss);
          if (boardSheet) {
            const sheets: CSSStyleSheet[] = [this.previewBaseSheet];
            if (shared) {
              sheets.push(shared.tokens, shared.pack);
            }
            sheets.push(boardSheet);
            if (shared) {
              sheets.push(shared.tweaks);
            }
            shadow.adoptedStyleSheets = sheets;
            usedAdopted = true;
          }
        } catch {
          usedAdopted = false;
        }
      }

      if (!usedAdopted) {
        const baseStyle = document.createElement('style');
        baseStyle.textContent = HUB_PREVIEW_BASE_CSS;
        shadow.appendChild(baseStyle);
        if (styleBundle?.tokensCss) {
          const s = document.createElement('style');
          s.textContent = styleBundle.tokensCss;
          shadow.appendChild(s);
        }
        if (styleBundle?.packCss) {
          const s = document.createElement('style');
          s.textContent = styleBundle.packCss;
          shadow.appendChild(s);
        }
        if (wrappedBoardCss) {
          const s = document.createElement('style');
          s.textContent = wrappedBoardCss;
          shadow.appendChild(s);
        }
        if (styleBundle?.tweaksCss) {
          const s = document.createElement('style');
          s.textContent = styleBundle.tweaksCss;
          shadow.appendChild(s);
        }
      }

      const contentWrap = document.createElement('div');
      contentWrap.className = 'ag-board-root';
      contentWrap.style.cssText = 'width:100%;height:100%;position:relative;overflow:hidden;';
      contentWrap.innerHTML = entry.html;
      const frames = contentWrap.querySelectorAll(HUB_DEVICE_FRAME_SELECTOR);
      for (let i = 0; i < frames.length; i += 1) {
        const frame = frames[i];
        if (!frame) continue;
        const existing = frame.getAttribute('data-surface-mode');
        if (existing !== 'light' && existing !== 'dark') {
          frame.setAttribute('data-surface-mode', naturalSurfaceMode);
        }
      }
      shadow.appendChild(contentWrap);

      viewport.appendChild(hostEl);
      slot.appendChild(viewport);
      this.updateSlotLiveScale(slot);
    }
  }

  private syncStageBackdropPolarity(slot: HTMLElement, isLight: boolean): void {
    const projStage = slot.closest<HTMLElement>('.proj-stage');
    if (projStage) {
      // Only let the first slot in a multi-phone stage dictate the stage backdrop
      const firstSlot = projStage.querySelector<HTMLElement>('[data-preview-slot="true"]');
      if (firstSlot === slot) {
        projStage.classList.toggle('proj-stage--light', isLight);
      }
      return;
    }
    const draftThumb = slot.closest<HTMLElement>('.draft-thumb');
    if (draftThumb) {
      draftThumb.classList.toggle('draft-thumb--light', isLight);
    }
  }

  private rescaleMountedLivePreviews(main: HTMLElement): void {
    const slots = main.querySelectorAll<HTMLElement>('[data-preview-slot="true"][data-preview-kind="dom"]');
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (slot) this.updateSlotLiveScale(slot);
    }
  }

  private updateSlotLiveScale(slot: HTMLElement): void {
    const viewport = slot.querySelector<HTMLElement>('.hub-live-viewport');
    const hostEl = viewport?.querySelector<HTMLElement>('.hub-live-host');
    if (!viewport || !hostEl) return;

    const boardW = Math.max(1, Number(viewport.dataset.boardW) || 1280);
    const boardH = Math.max(1, Number(viewport.dataset.boardH) || 800);
    const fitMode = viewport.dataset.fitMode || 'desktop';

    const fallbackW = fitMode === 'phone' ? 88 : 280;
    const fallbackH = fitMode === 'phone' ? 166 : 168;
    const slotW = slot.clientWidth > 8 ? slot.clientWidth : fallbackW;
    const slotH = slot.clientHeight > 8 ? slot.clientHeight : fallbackH;

    const scaleW = slotW / boardW;
    const scaleH = slotH / boardH;

    let scale: number;
    let tx = 0;
    let ty = 0;

    if (fitMode === 'contain') {
      scale = Math.min(scaleW, scaleH);
      tx = Math.max(0, (slotW - boardW * scale) / 2);
      ty = Math.max(0, (slotH - boardH * scale) / 2);
    } else if (fitMode === 'phone') {
      scale = scaleW;
      tx = 0;
      ty = 0;
    } else if (boardH * scaleW <= slotH * 1.06) {
      // Standard 16:9 / 16:10 boards fit completely inside the slot without clipping bottom chrome
      scale = Math.min(scaleW, scaleH);
      tx = Math.max(0, (slotW - boardW * scale) / 2);
      ty = Math.max(0, (slotH - boardH * scale) / 2);
    } else {
      // Tall scrollable web/doc pages fill width cleanly from the top fold
      scale = scaleW;
      tx = 0;
      ty = 0;
    }

    hostEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
  }
}
