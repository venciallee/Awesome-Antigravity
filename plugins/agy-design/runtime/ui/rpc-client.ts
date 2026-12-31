/**
 * Zero-dependency SEP-1865 MCP App JSON-RPC 2.0 Bridge over `window.parent.postMessage`,
 * Bounded 4-Lane Priority RPC Scheduler (<= 14/24 in-flight cap),
 * Gesture-Coalesced Undo/Redo Command Stack (200 tx, contentHash-safe),
 * and Single-Flight Coalesced Eager Persistence Queue (`design_app_apply_ops`).
 */

export interface HostCapabilities {
  serverTools?: boolean | Record<string, unknown>;
  message?: boolean | Record<string, unknown>;
  updateModelContext?: boolean | Record<string, unknown>;
  openLinks?: boolean | Record<string, unknown>;
}

/**
 * Capability-aware surface routing:
 * - Antigravity `global` view has no owning conversation (both `message` & `updateModelContext` absent)
 *   -> boot into Full-Page Design Library Hub.
 * - Antigravity `aux_pane` has `message` and/or `updateModelContext` -> boot straight into Infinite Canvas.
 */
export function resolveInitialSurfaceView(capabilities: HostCapabilities): 'library' | 'canvas' {
  const hasConversationSurface = Boolean(capabilities.message || capabilities.updateModelContext);
  return hasConversationSurface ? 'canvas' : 'library';
}

export interface HostContext {
  theme?: 'light' | 'dark';
  styles?: {
    variables?: Record<string, string>;
  };
  platform?: string;
  displayMode?: string;
  locale?: string;
  timeZone?: string;
  containerDimensions?: {
    maxHeight?: number;
    width?: number;
    height?: number;
  };
}

export interface ToolCallResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export interface PromptAgentResult {
  dispatched: boolean;
  mode: string;
  conversationId?: string | null;
  prompt: string;
  reason?: string;
}

export interface ModelContextBlock {
  type: 'text' | 'resource_link';
  text?: string;
  uri?: string;
  name?: string;
  title?: string;
  _meta?: Record<string, unknown>;
}

export type TransportKind = 'mcp' | 'native' | 'standalone';

export interface PostMessageTransport {
  postMessage: (message: unknown, targetOrigin: string) => void;
  addMessageListener: (handler: (event: { data: unknown }) => void) => () => void;
}

export interface NativeBridgeRequestPayload {
  requestId: string;
  jsonrpc: '2.0';
  method: string;
  params: Record<string, unknown>;
}

export interface NativeBridgeResolvePayload {
  requestId: string;
  result?: unknown;
  error?: string | { message?: string; code?: number };
}

export interface NativeBridgeAdapter {
  postMessage?: (message: unknown) => unknown;
  callTool?: (name: string, args: Record<string, unknown>, requestId?: string) => unknown;
  invoke?: (payload: NativeBridgeRequestPayload) => unknown;
  hostContext?: HostContext;
  hostCapabilities?: HostCapabilities;
}

export interface NativeBridgeGlobalLike {
  __AGY_NATIVE_BRIDGE__?: NativeBridgeAdapter;
  __AGY_NATIVE_BRIDGE_RESOLVE__?: (
    requestIdOrEnvelope: string | NativeBridgeResolvePayload,
    resultOrJson?: unknown,
    errorOrJson?: unknown,
  ) => void;
  webkit?: {
    messageHandlers?: {
      agyDesign?: {
        postMessage: (message: unknown) => void;
      };
    };
  };
  AgyDesignAndroid?: {
    postMessage?: (messageJson: string) => void;
    callTool?: (messageJson: string) => void;
    invoke?: (messageJson: string) => void;
  };
}

export type NativeHostKind = 'custom' | 'ios-wkwebview' | 'android-webview';

interface PendingRpcRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

function getDefaultNativeGlobal(): NativeBridgeGlobalLike | null {
  if (typeof window !== 'undefined') {
    return window as unknown as NativeBridgeGlobalLike;
  }
  if (typeof globalThis !== 'undefined') {
    return globalThis as unknown as NativeBridgeGlobalLike;
  }
  return null;
}

export function detectNativeBridgeHost(
  hostGlobal?: NativeBridgeGlobalLike | null,
): NativeHostKind | null {
  const g = hostGlobal ?? getDefaultNativeGlobal();
  if (!g) return null;
  if (
    g.__AGY_NATIVE_BRIDGE__ &&
    typeof g.__AGY_NATIVE_BRIDGE__ === 'object' &&
    (typeof g.__AGY_NATIVE_BRIDGE__.callTool === 'function' ||
      typeof g.__AGY_NATIVE_BRIDGE__.invoke === 'function' ||
      typeof g.__AGY_NATIVE_BRIDGE__.postMessage === 'function')
  ) {
    return 'custom';
  }
  if (typeof g.webkit?.messageHandlers?.agyDesign?.postMessage === 'function') {
    return 'ios-wkwebview';
  }
  if (
    g.AgyDesignAndroid &&
    (typeof g.AgyDesignAndroid.postMessage === 'function' ||
      typeof g.AgyDesignAndroid.invoke === 'function' ||
      typeof g.AgyDesignAndroid.callTool === 'function')
  ) {
    return 'android-webview';
  }
  return null;
}

function tryParseJsonIfEncoded(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return val;
    }
  }
  return val;
}

function isThenable(val: unknown): val is PromiseLike<unknown> {
  return Boolean(val && (typeof val === 'object' || typeof val === 'function') && typeof (val as { then?: unknown }).then === 'function');
}

/**
 * Native WebView bridge transport supporting:
 * - `window.__AGY_NATIVE_BRIDGE__` (Promise-returning or async callback)
 * - iOS WKWebView `window.webkit.messageHandlers.agyDesign.postMessage`
 * - Android WebView `window.AgyDesignAndroid.postMessage` (JSON stringified)
 * Responses resolve via `window.__AGY_NATIVE_BRIDGE_RESOLVE__(requestId, result, error?)`.
 */
export class NativeBridgeTransport {
  public readonly hostKind: NativeHostKind;
  private readonly hostGlobal: NativeBridgeGlobalLike;
  private readonly pending = new Map<string, PendingRpcRequest>();
  private nextSeq = 1;
  private disposed = false;

  constructor(hostGlobal?: NativeBridgeGlobalLike | null) {
    const g = hostGlobal ?? getDefaultNativeGlobal();
    const detected = detectNativeBridgeHost(g);
    if (!g || !detected) {
      throw new Error('No native bridge host available');
    }
    this.hostGlobal = g;
    this.hostKind = detected;
    this.installResolver();
  }

  public getHostContext(): HostContext | undefined {
    return this.hostGlobal.__AGY_NATIVE_BRIDGE__?.hostContext;
  }

  public getHostCapabilities(): HostCapabilities | undefined {
    return this.hostGlobal.__AGY_NATIVE_BRIDGE__?.hostCapabilities;
  }

  public getPendingCount(): number {
    return this.pending.size;
  }

  public sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 30000,
  ): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(new Error('Native bridge transport disposed'));
    }

    const requestId = `nb_${this.nextSeq++}_${Date.now().toString(36)}`;
    const payload: NativeBridgeRequestPayload = {
      requestId,
      jsonrpc: '2.0',
      method,
      params,
    };

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Native bridge timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);

      this.pending.set(requestId, { resolve, reject, timer });

      try {
        const directReturn = this.dispatchToHost(payload);
        if (isThenable(directReturn)) {
          directReturn.then(
            (val) => this.resolveRequest(requestId, val),
            (err) =>
              this.resolveRequest(
                requestId,
                undefined,
                err instanceof Error ? err.message : String(err),
              ),
          );
        }
      } catch (err) {
        const req = this.pending.get(requestId);
        if (req) {
          this.pending.delete(requestId);
          if (req.timer) clearTimeout(req.timer);
        }
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public resolveRequest(requestId: string, result?: unknown, error?: unknown): boolean {
    const req = this.pending.get(requestId);
    if (!req) return false;
    this.pending.delete(requestId);
    if (req.timer) clearTimeout(req.timer);

    if (error !== undefined && error !== null && error !== '') {
      const parsedErr = tryParseJsonIfEncoded(error);
      const msg =
        typeof parsedErr === 'string'
          ? parsedErr
          : typeof parsedErr === 'object' && parsedErr !== null && 'message' in parsedErr
            ? String((parsedErr as { message?: unknown }).message ?? 'Native bridge error')
            : String(parsedErr);
      req.reject(new Error(msg));
      return true;
    }

    req.resolve(tryParseJsonIfEncoded(result));
    return true;
  }

  public dispose(): void {
    this.disposed = true;
    for (const req of this.pending.values()) {
      if (req.timer) clearTimeout(req.timer);
      req.reject(new Error('Native bridge disposed'));
    }
    this.pending.clear();
  }

  private dispatchToHost(payload: NativeBridgeRequestPayload): unknown {
    const adapter = this.hostGlobal.__AGY_NATIVE_BRIDGE__;
    if (adapter && typeof adapter === 'object') {
      if (payload.method === 'tools/call' && typeof adapter.callTool === 'function') {
        return adapter.callTool(
          String(payload.params.name ?? ''),
          (payload.params.arguments ?? {}) as Record<string, unknown>,
          payload.requestId,
        );
      }
      if (typeof adapter.invoke === 'function') {
        return adapter.invoke(payload);
      }
      if (typeof adapter.postMessage === 'function') {
        return adapter.postMessage(payload);
      }
    }

    const wkHandler = this.hostGlobal.webkit?.messageHandlers?.agyDesign;
    if (wkHandler && typeof wkHandler.postMessage === 'function') {
      wkHandler.postMessage(payload);
      return undefined;
    }

    const android = this.hostGlobal.AgyDesignAndroid;
    if (android) {
      const json = JSON.stringify(payload);
      if (typeof android.postMessage === 'function') {
        android.postMessage(json);
        return undefined;
      }
      if (typeof android.invoke === 'function') {
        android.invoke(json);
        return undefined;
      }
      if (typeof android.callTool === 'function') {
        android.callTool(json);
        return undefined;
      }
    }

    throw new Error('Native bridge handler disappeared');
  }

  private installResolver(): void {
    const prevResolver = this.hostGlobal.__AGY_NATIVE_BRIDGE_RESOLVE__;
    this.hostGlobal.__AGY_NATIVE_BRIDGE_RESOLVE__ = (
      requestIdOrEnvelope: string | NativeBridgeResolvePayload,
      resultOrJson?: unknown,
      errorOrJson?: unknown,
    ) => {
      let reqId = '';
      let res = resultOrJson;
      let err = errorOrJson;

      if (typeof requestIdOrEnvelope === 'string') {
        const maybeParsed = tryParseJsonIfEncoded(requestIdOrEnvelope);
        if (maybeParsed && typeof maybeParsed === 'object' && 'requestId' in maybeParsed) {
          const env = maybeParsed as NativeBridgeResolvePayload;
          reqId = String(env.requestId ?? '');
          res = env.result;
          err = env.error;
        } else {
          reqId = requestIdOrEnvelope;
        }
      } else if (requestIdOrEnvelope && typeof requestIdOrEnvelope === 'object') {
        reqId = String(requestIdOrEnvelope.requestId ?? '');
        res = requestIdOrEnvelope.result;
        err = requestIdOrEnvelope.error;
      }

      if (reqId && this.resolveRequest(reqId, res, err)) {
        return;
      }
      if (typeof prevResolver === 'function') {
        prevResolver(requestIdOrEnvelope, resultOrJson, errorOrJson);
      }
    };
  }
}

export function createNativeBridgeTransport(
  hostGlobal?: NativeBridgeGlobalLike | null,
): NativeBridgeTransport | null {
  const g = hostGlobal ?? getDefaultNativeGlobal();
  if (!detectNativeBridgeHost(g)) return null;
  return new NativeBridgeTransport(g);
}

export interface QueuedApplyOpsEntry {
  args: Record<string, unknown>;
  enqueuedAt: number;
  attempts: number;
  lastError?: string;
}

/**
 * In-memory FIFO offline retry queue for `design_app_apply_ops` batches
 * (strictly in-memory only to respect MCP App CSP sandbox).
 */
export class OfflineApplyOpsQueue {
  private readonly maxEntries: number;
  private readonly entries: QueuedApplyOpsEntry[] = [];

  constructor(maxEntries = 200) {
    this.maxEntries = Math.max(10, maxEntries);
  }

  public size(): number {
    return this.entries.length;
  }

  public getEntries(): ReadonlyArray<QueuedApplyOpsEntry> {
    return this.entries.slice();
  }

  public enqueue(args: Record<string, unknown>, lastError?: string): QueuedApplyOpsEntry {
    const entry: QueuedApplyOpsEntry = {
      args: { ...args },
      enqueuedAt: Date.now(),
      attempts: 1,
      ...(lastError ? { lastError } : {}),
    };
    this.entries.push(entry);
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return entry;
  }

  public clear(): void {
    this.entries.length = 0;
  }

  public async flush(
    send: (args: Record<string, unknown>) => Promise<ToolCallResult>,
  ): Promise<{ flushed: number; remaining: number; errors: string[] }> {
    let flushed = 0;
    const errors: string[] = [];

    while (this.entries.length > 0) {
      const head = this.entries[0];
      if (!head) break;
      try {
        const res = await send(head.args);
        if (res?.isError) {
          // Business rejection (e.g. ERR_BOARD_FROZEN) should not block later ops indefinitely
          this.entries.shift();
          const msg = res.content?.[0]?.text ?? 'apply_ops rejected by server';
          errors.push(msg);
          continue;
        }
        this.entries.shift();
        flushed++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        head.attempts++;
        head.lastError = msg;
        errors.push(msg);
        break;
      }
    }

    return { flushed, remaining: this.entries.length, errors };
  }
}

function isRetryableOfflineError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('err_board_frozen') ||
    msg.includes('err_conflict') ||
    msg.includes('err_privacy_blocked') ||
    msg.includes('err_invalid')
  ) {
    return false;
  }
  return (
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('disconnect') ||
    msg.includes('unavailable') ||
    msg.includes('no mcp host transport') ||
    msg.includes('bridge') ||
    msg.includes('econn') ||
    msg.includes('failed to fetch')
  );
}

export function applyHostStyleVariablesToDocument(
  variables: Record<string, string> | undefined,
  theme?: 'light' | 'dark',
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme) {
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-surface-mode', theme);
    root.style.colorScheme = theme;
    const appEl = document.getElementById('app');
    if (appEl) appEl.setAttribute('data-theme', theme);
  }
  if (!variables) return;
  for (const [key, value] of Object.entries(variables)) {
    if (key.startsWith('--') && typeof value === 'string') {
      root.style.setProperty(key, value);
    }
  }
}

function createBrowserTransport(): PostMessageTransport | null {
  if (typeof window === 'undefined' || !window.parent || window.parent === window) {
    return null;
  }
  return {
    postMessage: (message: unknown, targetOrigin: string) => {
      window.parent.postMessage(message, targetOrigin);
    },
    addMessageListener: (handler: (event: { data: unknown }) => void) => {
      const wrapped = (ev: MessageEvent) => handler({ data: ev.data });
      window.addEventListener('message', wrapped);
      return () => window.removeEventListener('message', wrapped);
    },
  };
}

/**
 * Zero-dep SEP-1865 MCP App client speaking JSON-RPC 2.0 over postMessage.
 */
export class McpAppBridge {
  public ontoolinput: ((params: { arguments?: Record<string, unknown> }) => void) | null = null;
  public ontoolresult: ((result: ToolCallResult) => void) | null = null;
  public ontoolcancelled: ((params: { reason?: string }) => void) | null = null;
  public onhostcontextchanged: ((ctx: HostContext) => void) | null = null;

  private readonly appName: string;
  private readonly appVersion: string;
  private readonly transport: PostMessageTransport | null;
  private readonly nativeTransport: NativeBridgeTransport | null;
  private readonly transportKind: TransportKind;
  private readonly pending: Map<number, PendingRpcRequest>;
  private readonly offlineApplyOpsQueue: OfflineApplyOpsQueue;
  private nextId = 1;
  private hostCapabilities: HostCapabilities = {};
  private hostContext: HostContext = {};
  private connected = false;
  private detachListener: (() => void) | null = null;

  constructor(
    appInfo: { name: string; version: string },
    transport?: PostMessageTransport | NativeBridgeTransport | null,
    options?: { nativeGlobal?: NativeBridgeGlobalLike | null; maxOfflineOps?: number },
  ) {
    this.appName = appInfo.name;
    this.appVersion = appInfo.version;
    this.pending = new Map<number, PendingRpcRequest>();
    this.offlineApplyOpsQueue = new OfflineApplyOpsQueue(options?.maxOfflineOps ?? 200);

    if (transport instanceof NativeBridgeTransport) {
      this.nativeTransport = transport;
      this.transport = null;
      this.transportKind = 'native';
    } else if (transport !== undefined) {
      this.nativeTransport = null;
      this.transport = transport;
      this.transportKind = transport ? 'mcp' : 'standalone';
    } else {
      const autoNative = createNativeBridgeTransport(options?.nativeGlobal);
      if (autoNative) {
        this.nativeTransport = autoNative;
        this.transport = null;
        this.transportKind = 'native';
      } else {
        this.nativeTransport = null;
        this.transport = createBrowserTransport();
        this.transportKind = this.transport ? 'mcp' : 'standalone';
      }
    }
  }

  public getTransportKind(): TransportKind {
    return this.transportKind;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getOfflineApplyOpsCount(): number {
    return this.offlineApplyOpsQueue.size();
  }

  public getOfflineApplyOpsQueue(): ReadonlyArray<QueuedApplyOpsEntry> {
    return this.offlineApplyOpsQueue.getEntries();
  }

  public async flushOfflineApplyOps(): Promise<{
    flushed: number;
    remaining: number;
    errors: string[];
  }> {
    return this.offlineApplyOpsQueue.flush((args) =>
      this.dispatchRawServerTool('design_app_apply_ops', args),
    );
  }

  public getHostCapabilities(): HostCapabilities {
    return { ...this.hostCapabilities };
  }

  public canSendMessage(): boolean {
    return Boolean(this.hostCapabilities.message);
  }

  public canUpdateModelContext(): boolean {
    return Boolean(this.hostCapabilities.updateModelContext);
  }

  public getHostContext(): HostContext {
    return { ...this.hostContext };
  }

  public async connect(): Promise<{ capabilities: HostCapabilities; hostContext: HostContext }> {
    if (this.nativeTransport) {
      this.hostCapabilities = {
        serverTools: true,
        message: true,
        updateModelContext: false,
        openLinks: true,
        ...(this.nativeTransport.getHostCapabilities() ?? {}),
      };
      this.hostContext = {
        ...(this.nativeTransport.getHostContext() ?? {}),
      };
      this.connected = true;
      applyHostStyleVariablesToDocument(this.hostContext.styles?.variables, this.hostContext.theme);
      return { capabilities: this.hostCapabilities, hostContext: this.hostContext };
    }

    if (!this.transport) {
      this.connected = false;
      return { capabilities: this.hostCapabilities, hostContext: this.hostContext };
    }

    if (!this.detachListener) {
      this.detachListener = this.transport.addMessageListener((ev) => this.handleIncoming(ev.data));
    }

    const res = (await this.sendRequest('ui/initialize', {
      protocolVersion: '2026-01-26',
      appInfo: { name: this.appName, version: this.appVersion },
      appCapabilities: {},
    })) as {
      hostCapabilities?: HostCapabilities;
      hostContext?: HostContext;
    };

    this.hostCapabilities = res?.hostCapabilities ?? {};
    this.hostContext = res?.hostContext ?? {};
    this.connected = true;

    applyHostStyleVariablesToDocument(this.hostContext.styles?.variables, this.hostContext.theme);

    this.sendNotification('ui/notifications/initialized', {});
    return { capabilities: this.hostCapabilities, hostContext: this.hostContext };
  }

  public dispose(): void {
    if (this.detachListener) {
      this.detachListener();
      this.detachListener = null;
    }
    this.nativeTransport?.dispose();
    for (const req of this.pending.values()) {
      if (req.timer) clearTimeout(req.timer);
      req.reject(new Error('MCP bridge disposed'));
    }
    this.pending.clear();
    this.connected = false;
  }

  public async callServerTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolCallResult> {
    if (name === 'design_app_apply_ops') {
      return this.callApplyOpsWithOfflineRetry(args);
    }
    return this.dispatchRawServerTool(name, args);
  }

  private async dispatchRawServerTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolCallResult> {
    const result = await this.sendRequest('tools/call', {
      name,
      arguments: args,
    });
    return (result ?? {}) as ToolCallResult;
  }

  private async callApplyOpsWithOfflineRetry(
    args: Record<string, unknown>,
  ): Promise<ToolCallResult> {
    if (this.offlineApplyOpsQueue.size() > 0) {
      const flushRes = await this.flushOfflineApplyOps();
      if (flushRes.remaining > 0) {
        this.offlineApplyOpsQueue.enqueue(args, flushRes.errors[0]);
        return {
          content: [{ type: 'text', text: 'Queued design_app_apply_ops for offline retry.' }],
          structuredContent: {
            queued: true,
            offline: true,
            queuedCount: this.offlineApplyOpsQueue.size(),
          },
          _meta: { offlineQueued: true },
        };
      }
    }

    try {
      return await this.dispatchRawServerTool('design_app_apply_ops', args);
    } catch (err) {
      if (isRetryableOfflineError(err)) {
        const reason = err instanceof Error ? err.message : String(err);
        this.offlineApplyOpsQueue.enqueue(args, reason);
        return {
          content: [{ type: 'text', text: `Queued design_app_apply_ops for offline retry (${reason}).` }],
          structuredContent: {
            queued: true,
            offline: true,
            queuedCount: this.offlineApplyOpsQueue.size(),
            reason,
          },
          _meta: { offlineQueued: true },
        };
      }
      throw err;
    }
  }

  public async promptAgent(
    prompt: string,
    title?: string,
    projectDir?: string,
  ): Promise<PromptAgentResult> {
    try {
      const res = await this.callServerTool('design_app_prompt_agent', {
        prompt,
        ...(title ? { title } : {}),
        ...(projectDir ? { projectDir } : {}),
      });
      const sc = res?.structuredContent;
      if (sc && typeof sc === 'object') {
        return {
          dispatched: Boolean(sc.dispatched),
          mode: typeof sc.mode === 'string' ? sc.mode : 'clipboard_fallback',
          conversationId:
            typeof sc.conversationId === 'string' || sc.conversationId === null
              ? (sc.conversationId as string | null)
              : null,
          prompt: typeof sc.prompt === 'string' ? sc.prompt : prompt,
          ...(typeof sc.reason === 'string' ? { reason: sc.reason } : {}),
        };
      }
      return {
        dispatched: false,
        mode: 'clipboard_fallback',
        prompt,
        reason: 'Empty response from design_app_prompt_agent.',
      };
    } catch (err) {
      return {
        dispatched: false,
        mode: 'clipboard_fallback',
        prompt,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async initStarterSpec(
    templateId: string,
    projectName?: string,
    workspaceRoot?: string,
  ): Promise<ToolCallResult> {
    return this.callServerTool('design_init_spec_from_template', {
      templateId,
      ...(projectName ? { brandName: projectName } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      createSpecBoard: true,
    });
  }

  public async upsertBoard(params: {
    id: string;
    title: string;
    html: string;
    platform?: string;
    width: number;
    height: number;
    x?: number;
    y?: number;
    pageId?: string;
    workspaceRoot?: string;
  }): Promise<ToolCallResult> {
    return this.callServerTool('design_upsert_board', {
      id: params.id,
      label: params.title,
      title: params.title,
      html: params.html,
      w: params.width,
      h: params.height,
      width: params.width,
      height: params.height,
      ...(params.platform ? { platform: params.platform } : {}),
      ...(params.x !== undefined ? { x: params.x } : {}),
      ...(params.y !== undefined ? { y: params.y } : {}),
      ...(params.pageId ? { pageId: params.pageId } : {}),
      ...(params.workspaceRoot ? { workspaceRoot: params.workspaceRoot } : {}),
    });
  }

  public async importFromClaude(params: {
    sourcePath: string;
    mode?: string;
    dryRun?: boolean;
    workspaceRoot?: string;
  }): Promise<ToolCallResult> {
    return this.callServerTool('design_import_claude', {
      sourcePath: params.sourcePath,
      ...(params.mode ? { mode: params.mode } : {}),
      ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
      ...(params.workspaceRoot ? { workspaceRoot: params.workspaceRoot } : {}),
    });
  }

  public async updateModelContext(content: ModelContextBlock[]): Promise<void> {
    if (!this.hostCapabilities.updateModelContext) return;
    await this.sendRequest('ui/update-model-context', { content });
  }

  public async sendMessage(
    text: string,
    meta?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.hostCapabilities.message) {
      return { ignored: true };
    }
    const params: Record<string, unknown> = {
      role: 'user',
      content: [{ type: 'text', text }],
    };
    if (meta) params._meta = meta;
    const res = await this.sendRequest('ui/message', params);
    return (res ?? {}) as Record<string, unknown>;
  }

  public async sendNewChatMessage(text: string): Promise<Record<string, unknown>> {
    return this.sendMessage(text, {
      'com.google.antigravity/message': { target: 'new' },
    });
  }

  public sendRequest(method: string, params: Record<string, unknown>, timeoutMs = 30000): Promise<unknown> {
    if (this.nativeTransport) {
      return this.nativeTransport.sendRequest(method, params, timeoutMs);
    }
    if (!this.transport) {
      return Promise.reject(new Error(`No MCP host transport available for ${method}`));
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP RPC timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.transport?.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.transport) return;
    this.transport.postMessage({ jsonrpc: '2.0', method, params }, '*');
  }

  private handleIncoming(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Record<string, unknown>;
    if (msg.jsonrpc !== '2.0') return;

    // Response to an outgoing request
    if (typeof msg.id === 'number' && !('method' in msg)) {
      const req = this.pending.get(msg.id);
      if (!req) return;
      this.pending.delete(msg.id);
      if (req.timer) clearTimeout(req.timer);

      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string; code?: number };
        req.reject(new Error(errObj.message ?? `RPC error ${String(errObj.code ?? '')}`));
      } else {
        req.resolve(msg.result);
      }
      return;
    }

    // Incoming request (e.g. ping)
    if (typeof msg.method === 'string' && ('id' in msg)) {
      if (msg.method === 'ping') {
        this.transport?.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
      }
      return;
    }

    // Incoming host notification
    if (typeof msg.method === 'string') {
      const params = (msg.params ?? {}) as Record<string, unknown>;
      switch (msg.method) {
        case 'ui/notifications/tool-input':
          this.ontoolinput?.(params as { arguments?: Record<string, unknown> });
          break;
        case 'ui/notifications/tool-result':
          this.ontoolresult?.(params as ToolCallResult);
          break;
        case 'ui/notifications/tool-cancelled':
          this.ontoolcancelled?.(params as { reason?: string });
          break;
        case 'ui/notifications/host-context-changed': {
          const ctx = params as HostContext;
          this.hostContext = {
            ...this.hostContext,
            ...ctx,
            styles: ctx.styles ?? this.hostContext.styles,
          };
          applyHostStyleVariablesToDocument(ctx.styles?.variables, ctx.theme);
          this.onhostcontextchanged?.(ctx);
          break;
        }
        default:
          break;
      }
    }
  }
}

// ============================================================================
// Bounded 4-Lane Priority RPC Scheduler (<= 14 / 24 Antigravity in-flight cap)
// ============================================================================

export type RpcLane = 'write' | 'hydrate' | 'snapshot' | 'inspect';

interface QueuedRpcJob<T> {
  key?: string;
  lane: RpcLane;
  priority: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  cancelled: boolean;
}

const LANE_PRIORITY: Record<RpcLane, number> = {
  write: 0,
  hydrate: 1,
  snapshot: 2,
  inspect: 3,
};

const DEFAULT_LANE_CAPS: Record<RpcLane, number> = {
  write: 2,
  hydrate: 6,
  snapshot: 4,
  inspect: 2,
};

/**
 * Guarantees total concurrent MCP calls NEVER exceed `maxTotalInFlight` (default 14,
 * leaving safe headroom below Antigravity's 24-call hard ceiling) and reserves dedicated
 * slots for eager write persistence.
 */
export class BoundedRpcScheduler {
  private readonly maxTotalInFlight: number;
  private readonly laneCaps: Record<RpcLane, number>;
  private readonly inFlightByLane: Record<RpcLane, number>;
  private readonly queue: Array<QueuedRpcJob<unknown>>;
  private totalInFlight = 0;

  constructor(maxTotalInFlight = 14, laneCaps: Partial<Record<RpcLane, number>> = {}) {
    this.maxTotalInFlight = Math.min(20, Math.max(4, maxTotalInFlight));
    this.laneCaps = { ...DEFAULT_LANE_CAPS, ...laneCaps };
    this.inFlightByLane = { write: 0, hydrate: 0, snapshot: 0, inspect: 0 };
    this.queue = [];
  }

  public getInFlightCount(): number {
    return this.totalInFlight;
  }

  public getQueuedCount(): number {
    return this.queue.length;
  }

  public schedule<T>(lane: RpcLane, run: () => Promise<T>, key?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const job: QueuedRpcJob<unknown> = {
        key,
        lane,
        priority: LANE_PRIORITY[lane],
        run: run as () => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
        cancelled: false,
      };
      this.queue.push(job);
      this.queue.sort((a, b) => a.priority - b.priority);
      this.pump();
    });
  }

  /** Cancel queued (not yet started) jobs matching a key (e.g., off-screen board). */
  public cancelQueued(key: string): number {
    let cancelledCount = 0;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const job = this.queue[i];
      if (job && job.key === key) {
        job.cancelled = true;
        this.queue.splice(i, 1);
        job.reject(new Error(`Cancelled queued RPC job: ${key}`));
        cancelledCount++;
      }
    }
    return cancelledCount;
  }

  private pump(): void {
    while (this.totalInFlight < this.maxTotalInFlight && this.queue.length > 0) {
      let pickedIdx = -1;
      for (let i = 0; i < this.queue.length; i++) {
        const job = this.queue[i];
        if (!job || job.cancelled) continue;
        if (this.inFlightByLane[job.lane] < this.laneCaps[job.lane]) {
          pickedIdx = i;
          break;
        }
      }
      if (pickedIdx === -1) break;

      const job = this.queue.splice(pickedIdx, 1)[0];
      if (!job) break;

      this.totalInFlight++;
      this.inFlightByLane[job.lane]++;

      Promise.resolve()
        .then(() => job.run())
        .then(
          (res) => {
            this.totalInFlight--;
            this.inFlightByLane[job.lane]--;
            job.resolve(res);
            this.pump();
          },
          (err: unknown) => {
            this.totalInFlight--;
            this.inFlightByLane[job.lane]--;
            job.reject(err instanceof Error ? err : new Error(String(err)));
            this.pump();
          },
        );
    }
  }
}

// ============================================================================
// Design Ops, Gesture-Coalesced Undo/Redo Stack & Eager Persistence Queue
// ============================================================================

export type DesignOpType =
  | 'board.move'
  | 'board.resize'
  | 'board.delete'
  | 'board.duplicate'
  | 'board.setStatus'
  | 'edge.upsert'
  | 'edge.delete'
  | 'token.set'
  | 'tweak.set'
  | 'el.setText'
  | 'el.setStyle'
  | 'el.reorder'
  | 'el.insert'
  | 'el.delete'
  | 'el.toggleLock'
  | 'comment.upsert'
  | 'page.upsert'
  | 'page.delete'
  | 'packs.set'
  | 'camera.set';

export interface DesignOp {
  opId: string;
  type: DesignOpType;
  boardId?: string;
  ueId?: string;
  payload: Record<string, unknown>;
  inverse: Record<string, unknown>;
}

export interface HistoryTransaction {
  txId: string;
  label: string;
  timestamp: number;
  ops: DesignOp[];
  touchedBoardHashes: Record<string, string>;
  stale?: boolean;
}

export interface UndoRedoResult {
  applied: boolean;
  txId?: string;
  label?: string;
  ops: DesignOp[];
  skippedStaleLabels: string[];
}

let opSeqCounter = 1;
export function createOpId(prefix = 'op'): string {
  return `${prefix}_${Date.now().toString(36)}_${(opSeqCounter++).toString(36)}`;
}

function opCoalesceKey(op: DesignOp): string | null {
  switch (op.type) {
    case 'board.move':
    case 'board.resize':
      return `${op.type}:${op.boardId ?? ''}`;
    case 'el.setStyle':
    case 'el.setText':
      return `${op.type}:${op.boardId ?? ''}:${op.ueId ?? ''}`;
    case 'token.set':
    case 'tweak.set':
      return `${op.type}:${String(op.payload.key ?? op.payload.id ?? '')}`;
    case 'camera.set':
    case 'packs.set':
      return op.type;
    default:
      return null;
  }
}

export function mergeDesignOps(ops: readonly DesignOp[]): DesignOp[] {
  const merged: DesignOp[] = [];
  const indexByKey = new Map<string, number>();

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!op) continue;
    const key = opCoalesceKey(op);
    if (!key) {
      merged.push(op);
      continue;
    }

    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, merged.length);
      merged.push({
        ...op,
        payload: { ...op.payload },
        inverse: { ...op.inverse },
      });
      continue;
    }

    const prev = merged[existingIdx];
    if (!prev) continue;
    if (op.type === 'el.setStyle') {
      const prevStyles = (prev.payload.styles ?? {}) as Record<string, string>;
      const nextStyles = (op.payload.styles ?? {}) as Record<string, string>;
      const prevInv = (prev.inverse.styles ?? {}) as Record<string, string | null>;
      const nextInv = (op.inverse.styles ?? {}) as Record<string, string | null>;
      // Preserve earliest inverse for each property while taking latest forward value
      const combinedInv: Record<string, string | null> = { ...nextInv, ...prevInv };
      merged[existingIdx] = {
        ...prev,
        opId: op.opId,
        payload: { ...prev.payload, ...op.payload, styles: { ...prevStyles, ...nextStyles } },
        inverse: { ...prev.inverse, styles: combinedInv },
      };
    } else {
      // Keep original inverse (before gesture started), update forward payload to latest
      merged[existingIdx] = {
        ...prev,
        opId: op.opId,
        payload: { ...prev.payload, ...op.payload },
      };
    }
  }

  return merged;
}

export function invertDesignOp(op: DesignOp): DesignOp {
  return {
    opId: createOpId('inv'),
    type: op.type,
    boardId: op.boardId,
    ueId: op.ueId,
    payload: { ...op.inverse },
    inverse: { ...op.payload },
  };
}

/**
 * 200-transaction gesture-coalesced Undo/Redo command stack with agent-edit
 * `contentHash` interleaving safety.
 */
export class UndoRedoManager {
  private readonly maxTransactions: number;
  private readonly undoStack: HistoryTransaction[] = [];
  private readonly redoStack: HistoryTransaction[] = [];
  private activeGesture: {
    key: string;
    label: string;
    touchedBoardHashes: Record<string, string>;
    ops: DesignOp[];
  } | null = null;

  constructor(maxTransactions = 200) {
    this.maxTransactions = Math.max(10, maxTransactions);
  }

  public getUndoCount(): number {
    return this.undoStack.length;
  }

  public getRedoCount(): number {
    return this.redoStack.length;
  }

  public beginGesture(key: string, label: string, touchedBoardHashes: Record<string, string>): void {
    if (this.activeGesture && this.activeGesture.key !== key) {
      this.commitGesture();
    }
    if (!this.activeGesture) {
      this.activeGesture = {
        key,
        label,
        touchedBoardHashes: { ...touchedBoardHashes },
        ops: [],
      };
    }
  }

  public recordGestureOp(op: DesignOp): void {
    if (!this.activeGesture) {
      this.pushTransaction(op.type, [op], {});
      return;
    }
    this.activeGesture.ops.push(op);
  }

  public commitGesture(): HistoryTransaction | null {
    if (!this.activeGesture) return null;
    const g = this.activeGesture;
    this.activeGesture = null;
    if (g.ops.length === 0) return null;
    const coalesced = mergeDesignOps(g.ops);
    return this.pushTransaction(g.label, coalesced, g.touchedBoardHashes);
  }

  public pushTransaction(
    label: string,
    ops: readonly DesignOp[],
    touchedBoardHashes: Record<string, string>,
  ): HistoryTransaction {
    const tx: HistoryTransaction = {
      txId: createOpId('tx'),
      label,
      timestamp: Date.now(),
      ops: mergeDesignOps(ops),
      touchedBoardHashes: { ...touchedBoardHashes },
    };
    this.undoStack.push(tx);
    this.redoStack.length = 0;
    while (this.undoStack.length > this.maxTransactions) {
      this.undoStack.shift();
    }
    return tx;
  }

  /**
   * Mark transactions targeting an externally agent-modified board as stale so Cmd+Z
   * never silently clobbers fresh AI edits. Unaffected boards remain 100% undoable.
   */
  public markBoardExternallyModified(boardId: string, newContentHash: string): number {
    let marked = 0;
    const markList = (list: HistoryTransaction[]) => {
      for (let i = 0; i < list.length; i++) {
        const tx = list[i];
        if (!tx || tx.stale) continue;
        const prevHash = tx.touchedBoardHashes[boardId];
        if (prevHash !== undefined && prevHash !== newContentHash) {
          tx.stale = true;
          marked++;
        }
      }
    };
    markList(this.undoStack);
    markList(this.redoStack);
    return marked;
  }

  public undo(): UndoRedoResult {
    this.commitGesture();
    const skippedStaleLabels: string[] = [];

    while (this.undoStack.length > 0) {
      const tx = this.undoStack.pop();
      if (!tx) break;
      if (tx.stale) {
        skippedStaleLabels.push(tx.label);
        continue;
      }
      this.redoStack.push(tx);
      const inverseOps = tx.ops.slice().reverse().map(invertDesignOp);
      return {
        applied: true,
        txId: tx.txId,
        label: tx.label,
        ops: inverseOps,
        skippedStaleLabels,
      };
    }

    return { applied: false, ops: [], skippedStaleLabels };
  }

  public redo(): UndoRedoResult {
    this.commitGesture();
    const skippedStaleLabels: string[] = [];

    while (this.redoStack.length > 0) {
      const tx = this.redoStack.pop();
      if (!tx) break;
      if (tx.stale) {
        skippedStaleLabels.push(tx.label);
        continue;
      }
      this.undoStack.push(tx);
      return {
        applied: true,
        txId: tx.txId,
        label: tx.label,
        ops: tx.ops.slice(),
        skippedStaleLabels,
      };
    }

    return { applied: false, ops: [], skippedStaleLabels };
  }
}

export type PersistenceStatus = 'saved' | 'saving' | 'conflict' | 'error';

export interface ApplyOpsResponse {
  rev: number;
  updatedHashes?: Record<string, string>;
  conflict?: boolean;
}

export function isPermanentPersistenceError(err: unknown): boolean {
  if (
    err &&
    typeof err === 'object' &&
    'retryable' in err &&
    (err as { retryable?: unknown }).retryable === false
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  const upper = msg.toUpperCase();
  if (
    upper.includes('ERR_BOARD_FROZEN') ||
    upper.includes('OCC_CONFLICT') ||
    upper.includes('ERR_CONFLICT') ||
    upper.includes('ERR_PRIVACY_BLOCKED') ||
    upper.includes('ERR_INVALID') ||
    upper.includes('ERR_NOT_FOUND') ||
    upper.includes('ERR_BOARD_NOT_FOUND') ||
    upper.includes('ERR_FORBIDDEN')
  ) {
    return true;
  }
  // Match HTTP 4xx permanent client errors (excluding 408 Request Timeout and 429 Too Many Requests)
  const http4xx = msg.match(/\b(?:http\s*|status\s*[:=]?\s*)?(4\d{2})\b/i);
  if (http4xx && http4xx[1] && http4xx[1] !== '408' && http4xx[1] !== '429') {
    return true;
  }
  return false;
}

/**
 * Single-flight coalesced eager persistence queue for `design_app_apply_ops`.
 * - Immediate flush (`0ms`) on pointerup / blur / Enter / discrete edits.
 * - Debounced flush (`120ms`, maxWait `400ms`) on continuous scrub/typing.
 * - Strict single-flight serialized writes with OCC `baseRev` tracking.
 * - Exponential backoff + permanent-error classification (P0-3: zero infinite retry spin).
 */
export class EagerPersistenceQueue {
  private readonly dispatch: (baseRev: number, ops: DesignOp[]) => Promise<ApplyOpsResponse>;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly onStatus?: (status: PersistenceStatus, detail?: string) => void;

  private baseRev: number;
  private pendingOps: DesignOp[] = [];
  private quarantinedOps: DesignOp[] = [];
  private inFlight = false;
  private consecutiveFailures = 0;
  private retryExhausted = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAtMs = 0;

  constructor(params: {
    initialRev: number;
    dispatch: (baseRev: number, ops: DesignOp[]) => Promise<ApplyOpsResponse>;
    debounceMs?: number;
    maxWaitMs?: number;
    maxRetries?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    onStatus?: (status: PersistenceStatus, detail?: string) => void;
  }) {
    this.baseRev = params.initialRev;
    this.dispatch = params.dispatch;
    this.debounceMs = params.debounceMs ?? 120;
    this.maxWaitMs = params.maxWaitMs ?? 400;
    this.maxRetries = Math.max(0, params.maxRetries ?? 5);
    this.baseBackoffMs = Math.max(10, params.baseBackoffMs ?? 500);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, params.maxBackoffMs ?? 15000);
    this.onStatus = params.onStatus;
  }

  public getRev(): number {
    return this.baseRev;
  }

  public setRev(rev: number): void {
    if (rev > this.baseRev) {
      this.baseRev = rev;
    }
  }

  public getPendingCount(): number {
    return this.pendingOps.length;
  }

  public isSaving(): boolean {
    return this.inFlight || this.pendingOps.length > 0 || this.quarantinedOps.length > 0;
  }

  public getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  public getQuarantinedOps(): readonly DesignOp[] {
    return this.quarantinedOps.slice();
  }

  public isRetryExhausted(): boolean {
    return this.retryExhausted;
  }

  public dispose(): void {
    this.clearTimer();
  }

  public enqueue(ops: readonly DesignOp[], flushMode: 'immediate' | 'debounced' = 'debounced'): void {
    if (ops.length === 0) return;
    const now = Date.now();
    if (this.pendingOps.length === 0) {
      this.firstPendingAtMs = now;
    }
    this.retryExhausted = false;
    this.pendingOps = mergeDesignOps([...this.pendingOps, ...ops]);
    this.onStatus?.('saving');

    if (flushMode === 'immediate' || now - this.firstPendingAtMs >= this.maxWaitMs) {
      this.clearTimer();
      void this.flushNow();
      return;
    }

    this.clearTimer();
    const remainingMax = Math.max(0, this.maxWaitMs - (now - this.firstPendingAtMs));
    const delay = Math.min(this.debounceMs, remainingMax);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushNow();
    }, delay);
  }

  public async flushNow(): Promise<void> {
    this.clearTimer();
    if (this.inFlight || this.pendingOps.length === 0) return;

    this.inFlight = true;
    const batch = this.pendingOps.slice();
    this.pendingOps = [];
    this.firstPendingAtMs = 0;
    this.onStatus?.('saving');

    let hadError = false;
    try {
      const res = await this.dispatch(this.baseRev, batch);
      this.consecutiveFailures = 0;
      this.retryExhausted = false;
      if (typeof res.rev === 'number' && res.rev >= this.baseRev) {
        this.baseRev = res.rev;
      }
      if (res.conflict) {
        this.onStatus?.('conflict', 'Workspace updated externally');
      } else if (this.pendingOps.length === 0) {
        this.onStatus?.('saved');
      }
    } catch (err) {
      hadError = true;
      const msg = err instanceof Error ? err.message : String(err);
      if (isPermanentPersistenceError(err)) {
        // Non-retryable permanent rejection (ERR_BOARD_FROZEN, OCC_CONFLICT, 4xx): quarantine and never spin
        this.quarantinedOps.push(...batch);
        if (this.quarantinedOps.length > 50) {
          this.quarantinedOps.splice(0, this.quarantinedOps.length - 50);
        }
        this.consecutiveFailures = 0;
        const isConflict = msg.toUpperCase().includes('CONFLICT');
        this.onStatus?.(isConflict ? 'conflict' : 'error', msg);
      } else {
        // Transient error: re-prepend batch and schedule capped exponential backoff
        this.pendingOps = mergeDesignOps([...batch, ...this.pendingOps]);
        this.consecutiveFailures++;
        this.onStatus?.('error', msg);

        if (this.consecutiveFailures <= this.maxRetries) {
          const delay = Math.min(
            this.maxBackoffMs,
            this.baseBackoffMs * Math.pow(2, this.consecutiveFailures - 1),
          );
          this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            void this.flushNow();
          }, delay);
        } else {
          this.retryExhausted = true;
        }
      }
    } finally {
      this.inFlight = false;
      if (!hadError && this.pendingOps.length > 0 && !this.debounceTimer) {
        // Flush any edits accumulated while single-flight RPC was running
        void this.flushNow();
      }
    }
  }

  private clearTimer(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}
