import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
             
          
                
                  
              
                  
                  
                 
                   
               
                      
                
                     
import { importFromClaudeDesign } from '../import/claude-design.js';
import { sanitizeLogicJsForClassicScript } from '../export/standalone-html.js';
import {
  applyOps,
  atomicWriteFile,
  branchBoard,
  bulkUpdateBoards,
  compileTweaksToCss,
  copyBoard,
  createDesignProject,
  detectProjectSource,
  ensureDesignWorkspace,
  escapeHtmlText,
  getDiffPair,
  hasExplicitRegistryOverride,
  inferMimeType,
  isEphemeralTempPath,
  isWorkspaceInitialized,
  listAllDrafts,
  listProjects,
  listSnapshots,
  manageDesignProject,
  migrateTopologyToV2,
  patchBoard,
  promoteExploration,
  readActiveProjectRoot,
  readAssetChunk,
  readComments,
  readManifest,
  readTokensCss,
  readTweaks,
  recordRecentProject,
  resolveDesignPath,
  setActiveProject,
  setBoardStatus,
  upsertBoard,
} from '../storage/workspace.js';
import { runDesignGc } from '../storage/gc.js';
import { listAvailablePacks, resolveActivePacks } from '../packs/index.js';
import { compileBoard } from '../compiler/index.js';
import { getHubBoardPreviews } from '../compiler/hub-previews.js';
import { detachComponent, upsertComponent } from '../compiler/parts.js';
import { runDoctor } from '../cli/doctor.js';
import { initUeSpecFromTemplate, listUeSpecTemplates } from '../spec-template/index.js';
             
                    
                        
                
                   
                                   

export const CANVAS_RESOURCE_URI = 'ui://agy-design/canvas.html';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
const MAX_OPEN_CANVAS_PAYLOAD_BYTES = 32 * 1024;

                                    
               
                 
                      
                                       
                                  
 

                                        
              
               
                       
                   
                                  
 

                                     
              
                   
               
                                  
 

                             
                                  
                                                      

                                
                             
                                              
                    
 

                                                                                       

                          
                 
                              
                 
                                   
 

function errorReply(id                      , code        , message        )                          {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function okResult(text        , structuredContent                          )                {
  return {
    content: [{ type: 'text', text }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

export class DesignMcpServer {
                   serverInfo                                   ;
                   tools = new Map                                                             ();
                   resources = new Map 
           
                                                                                                   
   ();

  constructor(serverInfo                                   ) {
    this.serverInfo = serverInfo;
  }

  registerTool(def                   , handler                )       {
    this.tools.set(def.name, { def, handler });
  }

  listTools()                      {
    return [...this.tools.values()].map((t) => t.def);
  }

  registerResource(
    def                       ,
    handler                                                        ,
  )       {
    this.resources.set(def.uri, { def, handler });
  }

  listResources()                          {
    return [...this.resources.values()].map((r) => r.def);
  }

  async handleMessage(msg                )                                          {
    const { id, method, params } = msg;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    if (method === 'initialize') {
      const requestedVersion =
        typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: this.serverInfo,
        },
      };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: this.listTools() } };
    }
    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: this.listResources() } };
    }
    if (method === 'resources/read') {
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      const entry = this.resources.get(uri);
      if (!entry) {
        return errorReply(id, -32002, `Unknown resource: ${uri}`);
      }
      const content = await entry.handler();
      return { jsonrpc: '2.0', id, result: { contents: [content] } };
    }
    if (method === 'tools/call') {
      const name = typeof params?.name === 'string' ? params.name : '';
      const args =
        params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments                           )
          : {};
      const entry = this.tools.get(name);
      if (!entry) {
        return errorReply(id, -32601, `Unknown tool: ${name}`);
      }
      try {
        const result = await entry.handler(args);
        return { jsonrpc: '2.0', id, result };
      } catch (error) {
        const err = error                             ;
        const payload = {
          ok: false,
          code: err.code ?? 'TOOL_ERROR',
          error: err.message || String(error),
        };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            structuredContent: payload,
            content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          },
        };
      }
    }

    if (id === undefined) return null;
    return errorReply(id, -32601, `Method not found: ${method}`);
  }

  listen(
    input                        = process.stdin,
    output                        = process.stdout,
    onDrained             ,
  )       {
    const rl = createInterface({ input, crlfDelay: Infinity });
    let pending = 0;
    let closed = false;
    rl.on('close', () => {
      closed = true;
      if (pending === 0) onDrained?.();
    });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const reply = (payload                         ) => output.write(`${JSON.stringify(payload)}\n`);
      let parsed         ;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        reply(errorReply(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reply(errorReply(null, -32600, 'Invalid Request: expected JSON-RPC object'));
        return;
      }
      pending += 1;
      try {
        const response = await this.handleMessage(parsed                  );
        if (response) reply(response);
      } catch (err) {
        reply(
          errorReply(
            (parsed                  ).id,
            -32603,
            err instanceof Error ? err.message : String(err),
          ),
        );
      } finally {
        pending -= 1;
        if (pending === 0 && closed) onDrained?.();
      }
    });
  }
}

function getDefaultPluginRoot()         {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', '..');
}

function resolveWorkspaceRoot(
  args                         ,
  fallbackRoot        ,
  opts                             ,
)         {
  if (typeof args.workspaceRoot === 'string' && args.workspaceRoot.trim()) {
    return resolve(args.workspaceRoot);
  }
  if (typeof args.projectDir === 'string' && args.projectDir.trim()) {
    return resolve(args.projectDir);
  }
  if (process.env.AGY_DESIGN_WORKSPACE) {
    return resolve(process.env.AGY_DESIGN_WORKSPACE);
  }
  const absFallback = resolve(fallbackRoot);
  const allowActiveResolution = !isEphemeralTempPath(absFallback) || hasExplicitRegistryOverride();
  if (allowActiveResolution) {
    const activeRoot = readActiveProjectRoot();
    if (activeRoot) {
      if (opts?.isOpenCanvas) {
        return activeRoot;
      }
      // Unbound neutral workspace (no .design/ and no .git) resolves to active project
      if (!isWorkspaceInitialized(absFallback) && detectProjectSource(absFallback) !== 'repo') {
        return activeRoot;
      }
    }
  }
  return absFallback;
}

function buildCompactOpenManifest(
  workspaceRoot        ,
  manifest                ,
  availablePackIds          ,
  focusBoardId         ,
  activeProjectRoot         ,
)                          {
  const fullPayload                          = {
    workspaceRoot,
    ...(activeProjectRoot ? { activeProjectRoot } : {}),
    manifest,
    availablePackIds,
    ...(focusBoardId ? { focusBoardId } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(fullPayload), 'utf8') <= MAX_OPEN_CANVAS_PAYLOAD_BYTES) {
    return fullPayload;
  }

  // Large workspace fallback (>32 KiB): return compact summary manifest so trajectory stays tiny
  const compactBoards                          = {};
  for (const [id, b] of Object.entries(manifest.boards)) {
    compactBoards[id] = {
      id: b.id,
      label: b.label,
      platform: b.platform,
      renderMode: b.renderMode,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      contentHash: b.contentHash,
      dominantBg: b.dominantBg,
    };
  }
  return {
    workspaceRoot,
    ...(activeProjectRoot ? { activeProjectRoot } : {}),
    truncatedManifest: true,
    manifest: {
      schemaVersion: manifest.schemaVersion,
      projectId: manifest.projectId,
      title: manifest.title,
      rev: manifest.rev,
      tokensHash: manifest.tokensHash,
      tweaksHash: manifest.tweaksHash,
      activePacks: manifest.activePacks,
      defaultCamera: manifest.defaultCamera,
      boards: compactBoards,
      edgeCount: Object.keys(manifest.edges).length,
    },
    availablePackIds,
    ...(focusBoardId ? { focusBoardId } : {}),
  };
}

export function inferDefaultPacksForPlatform(platform         )           {
  switch ((platform ?? '').trim().toLowerCase()) {
    case 'ios':
      return ['apple-ios@26-liquid-glass'];
    case 'android':
      return ['android-m3@expressive'];
    case 'miniprogram':
      return ['miniprogram@wechat'];
    case 'web':
      return ['web@wcag2.2'];
    case 'game':
      return ['game-ui'];
    default:
      return [];
  }
}

const PREVIEW_MAX_INLINE_ASSET_BYTES = 2 * 1024 * 1024; // 2 MiB inline threshold for standalone previews

const STARTER_SCRIPT_BY_TAG                         = {
  'ag-ios-frame': 'ag-ios-frame.js',
  'ag-ios-navbar': 'ag-ios-frame.js',
  'ag-ios-tabbar': 'ag-ios-frame.js',
  'ag-ios-sheet': 'ag-ios-frame.js',
  'ag-android-frame': 'ag-android-frame.js',
  'ag-miniprogram-frame': 'ag-miniprogram-frame.js',
  'ag-window-frame': 'ag-window-frame.js',
  'ag-web-shell': 'ag-web-shell.js',
  'ag-deck-stage': 'ag-deck-stage.js',
  'ag-doc-page': 'ag-doc-page.js',
  'ag-flow-canvas': 'ag-flow-canvas.js',
  'ag-image-slot': 'ag-image-slot.js',
  'ag-motion-stage': 'ag-motion-stage.js',
  'ag-three-stage': 'ag-three-stage.js',
  'ag-tweaks-panel': 'ag-tweaks-panel.js',
};

function computePreviewColorLuminance(raw         )                {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  const hex3 = /^#([0-9a-f]{3})$/.exec(trimmed);
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(trimmed);
  let r        ;
  let g        ;
  let b        ;
  if (hex3?.[1]) {
    r = Number.parseInt(hex3[1][0]  + hex3[1][0] , 16) / 255;
    g = Number.parseInt(hex3[1][1]  + hex3[1][1] , 16) / 255;
    b = Number.parseInt(hex3[1][2]  + hex3[1][2] , 16) / 255;
  } else if (hex6?.[1]) {
    r = Number.parseInt(hex6[1].slice(0, 2), 16) / 255;
    g = Number.parseInt(hex6[1].slice(2, 4), 16) / 255;
    b = Number.parseInt(hex6[1].slice(4, 6), 16) / 255;
  } else {
    return null;
  }
  const toLin = (c        ) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function resolvePreviewSurfaceMode(html        , dominantBg         )                   {
  const explicit = /\bdata-surface-mode\s*=\s*["'](light|dark)["']/i.exec(html);
  if (explicit?.[1]) return explicit[1].toLowerCase() === 'dark' ? 'dark' : 'light';
  const frameMode =
    /<ag-(?:ios|android|miniprogram|window)-frame\b[^>]*\b(?:theme|appearance)\s*=\s*["'](light|dark)["']/i.exec(html);
  if (frameMode?.[1]) return frameMode[1].toLowerCase() === 'dark' ? 'dark' : 'light';
  const lum = computePreviewColorLuminance(dominantBg);
  if (lum !== null) return lum < 0.4 ? 'dark' : 'light';
  return 'light';
}

function resolveAssetsForStandalonePreview(workspaceRoot        , html        )         {
  const inlineOrRel = (relPath        )         => {
    const cleanRel = relPath
      .trim()
      .replace(/^(?:\.design\/)+/, '')
      .replace(/^(?:\.\.\/)+/, '')
      .replace(/^\.\//, '');
    try {
      const abs = resolveDesignPath(workspaceRoot, cleanRel);
      if (existsSync(abs) && statSync(abs).size <= PREVIEW_MAX_INLINE_ASSET_BYTES) {
        const mime = inferMimeType(abs);
        const b64 = readFileSync(abs).toString('base64');
        return `data:${mime};base64,${b64}`;
      }
    } catch {
      // Fall back to relative path from .design/previews/<id>.html
    }
    return `../${cleanRel}`;
  };

  // Resolve chunked data-ag-asset attributes left by compileBoard (> 128 KiB assets)
  let out = html.replace(
    /(<(?:img|source|video|audio)\b[^>]*?)\bsrc\s*=\s*(["'])\2([^>]*?)\bdata-ag-asset\s*=\s*(["'])([^"']+)\4/gi,
    (_m, pre        , q        , mid        , _q2        , relPath        ) =>
      `${pre}src=${q}${inlineOrRel(relPath)}${q}${mid}data-ag-asset=${q}${relPath}${q}`,
  );

  // Also resolve any unexpanded relative ../assets/, ./assets/, assets/, or .design/assets/ paths inside src=""
  out = out.replace(
    /(<(?:img|source|video|audio)\b[^>]*?\bsrc\s*=\s*)(["'])((?:\.design\/|\.\.\/|\.\/*)?assets\/[^"']+)\2/gi,
    (_m, pre        , q        , relRef        ) => `${pre}${q}${inlineOrRel(relRef)}${q}`,
  );

  // Resolve local assets inside CSS url(...) declarations as well
  out = out.replace(
    /url\(\s*(['"]?)((?:\.design\/|\.\.\/|\.\/*)?assets\/[^)'"]+)\1\s*\)/gi,
    (_m, _q        , relRef        ) => `url("${inlineOrRel(relRef)}")`,
  );

  return out;
}

function collectReferencedStarterScripts(pluginRoot        , html        )         {
  const files = new Set        ();
  for (const m of html.matchAll(/<(ag-[a-z0-9-]+)\b/gi)) {
    const tag = (m[1] ?? '').toLowerCase();
    const file = STARTER_SCRIPT_BY_TAG[tag];
    if (file) files.add(file);
  }
  if (files.size === 0) return '';
  const chunks           = [];
  for (const file of [...files].sort()) {
    const abs = join(pluginRoot, 'starters', 'src', file);
    if (!existsSync(abs)) continue;
    const raw = readFileSync(abs, 'utf8');
    const classic = sanitizeLogicJsForClassicScript(raw).replace(/<\/script/gi, '<\\/script');
    chunks.push(`(() => {\n${classic}\n})();`);
  }
  return chunks.join('\n');
}

/**
 * Compiles a 100% self-contained standalone preview HTML for one artboard:
 * inlines tokens.css, active pack tokens, tweaks.css, expanded <ag-part> components,
 * separated boards/<id>.css, referenced Starter Web Components, local assets, and
 * separated logic/<id>.js controller so Antigravity HTML Preview renders full fidelity.
 */
export function compileStandaloneBoardPreviewHtml(
  workspaceRoot        ,
  boardId        ,
  opts                        ,
)                                                           {
  const manifest = readManifest(workspaceRoot);
  const board = manifest.boards[boardId];
  if (!board) {
    throw new Error(`Board "${boardId}" not found for standalone preview`);
  }
  const compiled = compileBoard(workspaceRoot, boardId, { bypassCache: true });
  const tweaksCss = compileTweaksToCss(readTweaks(workspaceRoot));
  const resolvedPacks = resolveActivePacks(opts.pluginRoot, workspaceRoot, manifest.activePacks);
  const packTokensCss = (resolvedPacks.mergedTokensCss ?? '').trim();

  const surfaceMode = resolvePreviewSurfaceMode(compiled.html, board.dominantBg);
  const previewBodyHtml = resolveAssetsForStandalonePreview(workspaceRoot, compiled.html);
  const starterScripts = collectReferencedStarterScripts(opts.pluginRoot, previewBodyHtml);

  const isFramed = /<ag-(?:ios|android|miniprogram|window)-frame\b/i.test(previewBodyHtml);
  const isMobileWidth = board.w <= 520;
  const stageBg = surfaceMode === 'dark' ? '#111216' : '#ECEBE6';
  const boardBg = board.dominantBg || (surfaceMode === 'dark' ? '#0D0E12' : '#FFFFFF');
  const safeId = board.id.replace(/[^a-zA-Z0-9_-]/g, '-');
  const previewRelPath = `previews/${safeId}.html`;

  // Ensure :root receives token vars alongside :host, .ag-board-root
  const previewCss = resolveAssetsForStandalonePreview(
    workspaceRoot,
    [
      '@layer reset, tokens, pack, component, board, overrides, tweaks;',
      packTokensCss,
      compiled.css,
      tweaksCss,
    ]
      .filter(Boolean)
      .join('\n\n'),
  );

  const safeLogic = compiled.logicJs
    ? sanitizeLogicJsForClassicScript(compiled.logicJs).replace(/<\/script/gi, '<\\/script')
    : '';

  const logicBootstrap = safeLogic
    ? `<script>
(() => {
  const boardRoot = document.getElementById('ag-preview-root');
  if (!boardRoot) return;
  const onAction = (actionName, handler) => {
    boardRoot.addEventListener('click', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!target || !boardRoot.contains(target)) return;
      if (actionName === '*' || target.getAttribute('data-action') === actionName) {
        handler(ev, target);
      }
    });
  };
  try {
    ${safeLogic}
  } catch (err) {
    console.warn('[AGY Preview logic]', err);
  }
})();
</script>`
    : '';

  const starterScriptTag = starterScripts ? `<script>\n${starterScripts}\n</script>` : '';
  const rootWidthRule = isMobileWidth
    ? `width: ${board.w}px; min-height: ${board.h}px;`
    : `width: 100%; max-width: ${Math.max(board.w, 1200)}px; min-height: ${board.h}px;`;
  const rootFrameStyle = isFramed
    ? 'background: transparent; box-shadow: none; border-radius: 0;'
    : `background: ${escapeHtmlText(boardBg)}; ${isMobileWidth ? 'border-radius: 28px; box-shadow: 0 24px 64px rgba(0,0,0,0.22); overflow: hidden;' : 'box-shadow: 0 12px 40px rgba(0,0,0,0.14);'}`;

  const html = `<!doctype html>
<html lang="en" data-surface-mode="${surfaceMode}" data-platform="${escapeHtmlText(board.platform)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtmlText(board.label)} — AGY Design Preview</title>
  <style>
${previewCss}
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: ${isMobileWidth ? stageBg : escapeHtmlText(boardBg)};
    }
    .ag-preview-stage {
      min-height: 100vh;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      padding: ${isMobileWidth ? '24px 16px' : '0'};
      box-sizing: border-box;
    }
    #ag-preview-root.ag-board-root {
      position: relative;
      container-name: ag-board;
      container-type: inline-size;
      box-sizing: border-box;
      ${rootWidthRule}
      ${rootFrameStyle}
    }
  </style>
</head>
<body data-surface-mode="${surfaceMode}" data-platform="${escapeHtmlText(board.platform)}">
  <div class="ag-preview-stage">
    <div id="ag-preview-root" class="ag-board-root" data-board-id="${escapeHtmlText(board.id)}" data-platform="${escapeHtmlText(board.platform)}" data-surface-mode="${surfaceMode}">
${previewBodyHtml}
    </div>
  </div>
${starterScriptTag}
${logicBootstrap}
</body>
</html>
`;

  return { html, safeId, previewRelPath };
}

export function writeStandaloneBoardPreview(
  workspaceRoot        ,
  boardId        ,
  opts                        ,
)                                                          {
  const { html, previewRelPath } = compileStandaloneBoardPreviewHtml(workspaceRoot, boardId, opts);
  const absPath = resolveDesignPath(workspaceRoot, previewRelPath);
  atomicWriteFile(absPath, html);
  return {
    previewFile: `.design/${previewRelPath}`,
    absPath,
    bytes: Buffer.byteLength(html, 'utf8'),
  };
}

function loadCanvasHtml(pluginRoot        )         {
  const envPath = process.env.AGY_DESIGN_CANVAS_HTML;
  const candidates = [
    ...(envPath ? [resolve(envPath)] : []),
    join(pluginRoot, 'runtime', 'dist', 'ui', 'canvas.html'),
    join(pluginRoot, 'runtime', 'ui', 'index.html'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const html = readFileSync(candidate, 'utf8');
      const size = Buffer.byteLength(html, 'utf8');
      if (size > MAX_RESOURCE_BYTES) {
        throw new Error(`canvas.html exceeds 10 MiB cap (${size} bytes)`);
      }
      return html;
    }
  }
  return '<!doctype html><html><body><div id="app">AGY Design Canvas (run runtime/scripts/build.mjs)</div></body></html>';
}

export function createDesignMcpServer(opts    
                      
                                
 )                  {
  const pluginRoot = resolve(opts?.pluginRoot ?? getDefaultPluginRoot());
  const defaultWorkspaceRoot = resolve(opts?.defaultWorkspaceRoot ?? process.cwd());
  const server = new DesignMcpServer({ name: 'agy-design', version: '0.1.0' });

  const APP_ONLY_META = { ui: { visibility: ['app'] } };
  const OPEN_CANVAS_META = {
    ui: { resourceUri: CANVAS_RESOURCE_URI },
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'Design Canvas', hideFloatingComposer: true },
        { type: 'global', title: 'Design Studio' },
      ],
    },
  };

  // UI Resource (single self-contained HTML <= 10 MiB)
  server.registerResource(
    {
      uri: CANVAS_RESOURCE_URI,
      name: 'AGY Design Canvas',
      description: 'Offline 4-plane local design canvas MCP App (Shadow DOM + shared WebGL2 3D stage).',
      mimeType: MCP_APP_MIME,
      _meta: { ui: { prefersBorder: false } },
    },
    () => ({
      uri: CANVAS_RESOURCE_URI,
      mimeType: MCP_APP_MIME,
      text: loadCanvasHtml(pluginRoot),
      _meta: { ui: { prefersBorder: false } },
    }),
  );

  // 1. Entrypoint + Canvas Open/Refresh tool (compact <32 KiB manifest)
  server.registerTool(
    {
      name: 'design_open_canvas',
      title: 'Design Canvas',
      description:
        'Open or refresh the local AGY Design canvas in the side pane or studio view. Accepts empty {} for entrypoint launches and returns a compact manifest (<32 KiB). New workspaces default to neutral activePacks: [] unless platform or activePacks is specified.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace directory containing .design/' },
          focusBoardId: { type: 'string', description: 'Optional board ID to focus in viewport' },
          title: { type: 'string', description: 'Optional project title if initializing .design/' },
          platform: {
            type: 'string',
            description: 'Optional target platform (ios, android, miniprogram, web, game) to infer initial pack on new workspace',
          },
          activePacks: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional explicit active Design Pack IDs for a newly initialized workspace',
          },
        },
      },
      _meta: OPEN_CANVAS_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot, { isOpenCanvas: true });
      const explicitPacks = Array.isArray(args.activePacks)
        ? args.activePacks.filter((x)              => typeof x === 'string' && x.trim().length > 0)
        : undefined;
      const initialPacks =
        explicitPacks !== undefined
          ? explicitPacks
          : inferDefaultPacksForPlatform(typeof args.platform === 'string' ? args.platform : undefined);
      const manifest = ensureDesignWorkspace(workspaceRoot, {
        title: typeof args.title === 'string' ? args.title : undefined,
        activePacks: initialPacks,
      });
      recordRecentProject(workspaceRoot);
      const allowActive = !isEphemeralTempPath(workspaceRoot) || hasExplicitRegistryOverride();
      const activeProjectRoot = (allowActive ? readActiveProjectRoot() : undefined) ?? workspaceRoot;
      const focusBoardId = typeof args.focusBoardId === 'string' ? args.focusBoardId : undefined;
      const availablePackIds = listAvailablePacks(pluginRoot, workspaceRoot).map((p) => p.id);
      const compact = buildCompactOpenManifest(
        workspaceRoot,
        manifest,
        availablePackIds,
        focusBoardId,
        activeProjectRoot,
      );
      const boardCount = Object.keys(manifest.boards).length;
      const summary = `Opened "${manifest.title}" (rev ${manifest.rev}, ${boardCount} boards, packs: ${manifest.activePacks.join(', ') || 'none'}).`;
      return okResult(summary, compact);
    },
  );

  // 1b. Create New Design Project (visible to model + app)
  server.registerTool(
    {
      name: 'design_create_project',
      title: 'Create Design Project',
      description:
        'Create and register a new standalone or repo-linked AGY Design project, bind it as the active project, and return its manifest and summary.',
      inputSchema: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', description: 'Human-readable project name' },
          workspaceRoot: {
            type: 'string',
            description: 'Optional target directory (used when linking a repo or choosing a custom root)',
          },
          storage: {
            type: 'string',
            enum: ['standalone', 'repo'],
            description: 'Storage mode: standalone (default) or repo',
          },
          platform: {
            type: 'string',
            description: 'Default platform (ios, android, miniprogram, web, deck, doc, motion, 3d)',
          },
          activePacks: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional initial design pack IDs',
          },
        },
      },
      _meta: { ui: { visibility: ['model', 'app'] } },
    },
    async (args) => {
      const storage                            =
        args.storage === 'repo' || args.storage === 'standalone' ? args.storage : undefined;
      const res = createDesignProject({
        name: String(args.name ?? ''),
        workspaceRoot: typeof args.workspaceRoot === 'string' ? args.workspaceRoot : undefined,
        storage,
        platform: typeof args.platform === 'string' ? (args.platform                 ) : undefined,
        activePacks: Array.isArray(args.activePacks)
          ? args.activePacks.filter((x)              => typeof x === 'string')
          : undefined,
        defaultWorkspaceRoot,
      });
      return okResult(
        `Created project "${res.project.title}" at ${res.workspaceRoot} (${res.project.source}).`,
        res                                      ,
      );
    },
  );

  // 2. Doctor
  server.registerTool(
    {
      name: 'design_doctor',
      title: 'Design Doctor',
      description: 'Check local Node, Chromium, Blender, and ffmpeg availability and active design capabilities.',
      inputSchema: { type: 'object', properties: {} },
    },
    async () => {
      const report = runDoctor();
      return okResult(JSON.stringify(report, null, 2), report                                      );
    },
  );

  // 3. List / Resolve Packs
  server.registerTool(
    {
      name: 'design_list_packs',
      title: 'List Design Packs',
      description:
        'List available platform and aesthetic Design Packs across builtin, user, and workspace tiers, optionally resolving merged tokens/rules/guidance for packIds.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          packIds: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const available = listAvailablePacks(pluginRoot, workspaceRoot);
      const requested = Array.isArray(args.packIds)
        ? args.packIds.filter((x)              => typeof x === 'string')
        : null;
      const resolved = requested ? resolveActivePacks(pluginRoot, workspaceRoot, requested) : undefined;
      const payload = { available, ...(resolved ? { resolved } : {}) };
      return okResult(
        `Found ${available.length} design packs: ${available.map((p) => `${p.id} (${p.source})`).join(', ')}`,
        payload,
      );
    },
  );

  // 4. Design System Indexer (cross-module contract: runtime/src/indexer/index.ts)
  server.registerTool(
    {
      name: 'design_index_system',
      title: 'Index Local Design System',
      description:
        'Scan local workspace stacks (Tailwind, CSS, SwiftUI, Compose, Flutter, MiniProgram) into .design/tokens.json, tokens.css, and DESIGN.md.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          maxComponents: { type: 'number' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../indexer/index.js');
      const res = await mod.indexDesignSystem(workspaceRoot, {
        maxComponents: typeof args.maxComponents === 'number' ? args.maxComponents : undefined,
      });
      return okResult(
        `Indexed ${res.tokenCount} tokens and ${res.componentCount} components (${res.stacksDetected.join(', ') || 'none'}) -> ${res.designMdPath}`,
        res                                      ,
      );
    },
  );

  // 5. Design Drift Check
  server.registerTool(
    {
      name: 'design_sync_check',
      title: 'Check Design Sync Drift',
      description: 'Run 3-way SHA-256 drift detection between local codebase and .design/ artifacts.',
      inputSchema: {
        type: 'object',
        properties: { workspaceRoot: { type: 'string' } },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../indexer/index.js');
      const res = await mod.checkDesignDrift(workspaceRoot);
      return okResult(res.summary, res                                      );
    },
  );

  // 6. Get Manifest
  server.registerTool(
    {
      name: 'design_get_manifest',
      title: 'Get Canvas Manifest',
      description: 'Read current .design/canvas.json manifest, tweaks summary, and unresolved comment count.',
      inputSchema: {
        type: 'object',
        properties: { workspaceRoot: { type: 'string' } },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const manifest = readManifest(workspaceRoot);
      const tweaks = readTweaks(workspaceRoot);
      const comments = readComments(workspaceRoot);
      const openComments = Object.values(comments.threads).filter((t) => !t.resolved).length;
      return okResult(
        `Manifest "${manifest.title}" rev=${manifest.rev}, boards=${Object.keys(manifest.boards).length}, edges=${Object.keys(manifest.edges).length}, openComments=${openComments}`,
        { manifest, tweaksCount: tweaks.controls.length, openComments },
      );
    },
  );

  // 7. Upsert Board
  server.registerTool(
    {
      name: 'design_upsert_board',
      title: 'Create or Update Artboard',
      description:
        'Create or replace a single artboard (.design/boards/<id>.html or .scene.json, plus optional separated boards/<id>.css and logic/<id>.js), auto-compile all 4 layers, and return compact board metadata.',
      inputSchema: {
        type: 'object',
        required: ['id'],
        properties: {
          workspaceRoot: { type: 'string' },
          id: { type: 'string' },
          label: { type: 'string' },
          title: { type: 'string' },
          platform: { type: 'string' },
          renderMode: { type: 'string' },
          html: { type: 'string' },
          css: {
            type: 'string',
            description: 'Optional separated board stylesheet persisted to .design/boards/<id>.css',
          },
          logicJs: {
            type: 'string',
            description:
              'Optional separated interaction/state controller JS persisted to .design/logic/<id>.js. Executed inside a board-scoped controller with (boardRoot, onAction(action, handler)) bound via data-action / data-ue-id (top-level ESM export keywords are also automatically sanitized for classic scripts).',
          },
          sceneJson: { type: 'object' },
          x: { type: 'number' },
          y: { type: 'number' },
          w: { type: 'number' },
          h: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
          pageId: { type: 'string' },
          frameChrome: { type: 'string' },
          dominantBg: { type: 'string' },
        },
      },
      _meta: {
        ui: {
          visibility: ['model', 'app'],
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const id = String(args.id ?? '').trim();
      if (!id) throw new Error('board id is required');
      const resolvedLabel =
        typeof args.label === 'string'
          ? args.label
          : typeof args.title === 'string'
            ? args.title
            : undefined;
      const resolvedW =
        typeof args.w === 'number'
          ? args.w
          : typeof args.width === 'number'
            ? args.width
            : undefined;
      const resolvedH =
        typeof args.h === 'number'
          ? args.h
          : typeof args.height === 'number'
            ? args.height
            : undefined;
      const { manifest, board, cssFile, logicFile } = upsertBoard(workspaceRoot, {
        id,
        label: resolvedLabel,
        platform: typeof args.platform === 'string' ? (args.platform                 ) : undefined,
        renderMode:
          typeof args.renderMode === 'string' ? (args.renderMode                   ) : undefined,
        html: typeof args.html === 'string' ? args.html : undefined,
        css: typeof args.css === 'string' ? args.css : undefined,
        logicJs: typeof args.logicJs === 'string' ? args.logicJs : undefined,
        sceneJson:
          args.sceneJson && typeof args.sceneJson === 'object'
            ? (args.sceneJson                           )
            : undefined,
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        w: resolvedW,
        h: resolvedH,
        pageId: typeof args.pageId === 'string' ? args.pageId : undefined,
        frameChrome: typeof args.frameChrome === 'string' ? args.frameChrome : undefined,
        dominantBg: typeof args.dominantBg === 'string' ? args.dominantBg : undefined,
      });
      const compiled = compileBoard(workspaceRoot, board.id, { bypassCache: true });
      const preview = writeStandaloneBoardPreview(workspaceRoot, board.id, { pluginRoot });
      recordRecentProject(workspaceRoot);
      const extraFiles = [
        ...(cssFile ? [`css=${cssFile}`] : []),
        ...(logicFile ? [`logic=${logicFile}`] : []),
        `preview=${preview.previewFile}`,
      ];
      return okResult(
        `Upserted board "${board.id}" (${board.w}x${board.h}, rev=${manifest.rev}, ueIds=${compiled.ueIdIndex.length}, diagnostics=${compiled.diagnostics.length}, ${extraFiles.join(', ')}).`,
        {
          rev: manifest.rev,
          board,
          ...(cssFile ? { cssFile } : {}),
          ...(logicFile ? { logicFile } : {}),
          previewFile: preview.previewFile,
          ueIdCount: compiled.ueIdIndex.length,
          diagnostics: compiled.diagnostics,
        },
      );
    },
  );

  // 8. Surgical Patch Board
  server.registerTool(
    {
      name: 'design_patch_board',
      title: 'Patch Artboard Surgically',
      description:
        'Surgically update one element text, style override (<style id="ue-overrides">), board geometry, or full HTML with optional OCC contentHash check.',
      inputSchema: {
        type: 'object',
        required: ['boardId'],
        properties: {
          workspaceRoot: { type: 'string' },
          boardId: { type: 'string' },
          expectedContentHash: { type: 'string' },
          html: { type: 'string' },
          textPatch: {
            type: 'object',
            properties: { ueId: { type: 'string' }, text: { type: 'string' } },
          },
          stylePatch: {
            type: 'object',
            properties: { ueId: { type: 'string' }, styles: { type: 'object' } },
          },
          meta: { type: 'object' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const boardId = String(args.boardId ?? '').trim();
      if (!boardId) throw new Error('boardId is required');
      const { manifest, board } = patchBoard(workspaceRoot, {
        boardId,
        expectedContentHash:
          typeof args.expectedContentHash === 'string' ? args.expectedContentHash : undefined,
        html: typeof args.html === 'string' ? args.html : undefined,
        textPatch:
          args.textPatch && typeof args.textPatch === 'object'
            ? (args.textPatch                                  )
            : undefined,
        stylePatch:
          args.stylePatch && typeof args.stylePatch === 'object'
            ? (args.stylePatch                                                           )
            : undefined,
        meta:
          args.meta && typeof args.meta === 'object'
            ? (args.meta                           )
            : undefined,
      });
      const compiled = compileBoard(workspaceRoot, board.id, { bypassCache: true });
      const preview = writeStandaloneBoardPreview(workspaceRoot, board.id, { pluginRoot });
      recordRecentProject(workspaceRoot);
      return okResult(
        `Patched board "${board.id}" (rev=${manifest.rev}, hash=${board.contentHash}, diagnostics=${compiled.diagnostics.length}, preview=${preview.previewFile}).`,
        { rev: manifest.rev, board, previewFile: preview.previewFile, diagnostics: compiled.diagnostics },
      );
    },
  );

  // 9. Copy Board
  server.registerTool(
    {
      name: 'design_copy_board',
      title: 'Duplicate Artboard',
      description: 'Duplicate an existing artboard into a new board ID for rapid variant exploration.',
      inputSchema: {
        type: 'object',
        required: ['sourceBoardId', 'newBoardId'],
        properties: {
          workspaceRoot: { type: 'string' },
          sourceBoardId: { type: 'string' },
          newBoardId: { type: 'string' },
          label: { type: 'string' },
          offsetX: { type: 'number' },
          offsetY: { type: 'number' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const { manifest, board } = copyBoard(
        workspaceRoot,
        String(args.sourceBoardId ?? ''),
        String(args.newBoardId ?? ''),
        {
          label: typeof args.label === 'string' ? args.label : undefined,
          offsetX: typeof args.offsetX === 'number' ? args.offsetX : undefined,
          offsetY: typeof args.offsetY === 'number' ? args.offsetY : undefined,
        },
      );
      return okResult(`Copied board to "${board.id}" (rev=${manifest.rev}).`, {
        rev: manifest.rev,
        board,
      });
    },
  );

  // 10. Eval Probe (cross-module contract: runtime/src/eval/index.ts)
  server.registerTool(
    {
      name: 'design_probe',
      title: 'Run Design Eval Probes',
      description: 'Run deterministic Layer 1/3 design evaluation probes against workspace boards and active Design Packs.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          boardIds: { type: 'array', items: { type: 'string' } },
          layers: { type: 'array', items: { type: 'number' } },
          activePacks: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const manifest = readManifest(workspaceRoot);
      const mod = await import('../eval/index.js');
      const res = await mod.runDesignProbe(workspaceRoot, {
        boardIds: Array.isArray(args.boardIds)
          ? args.boardIds.filter((x)              => typeof x === 'string')
          : undefined,
        layers: Array.isArray(args.layers)
          ? (args.layers.filter((x) => x === 1 || x === 3)                )
          : undefined,
        activePacks: Array.isArray(args.activePacks)
          ? args.activePacks.filter((x)              => typeof x === 'string')
          : manifest.activePacks,
        pluginRoot,
      });
      const severityRank                         = { P0: 0, P1: 1, P2: 2 };
      const sortedFindings = [...(res.findings ?? [])].sort(
        (a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9),
      );
      const lines           = [res.summary];
      if (res.contactSheetPath) {
        lines.push(`Contact sheet: ${res.contactSheetPath}`);
      }
      const maxInlineFindings = 12;
      for (const f of sortedFindings.slice(0, maxInlineFindings)) {
        const uePart = f.ueId ? ` (${f.ueId})` : '';
        const fixPart = f.fixHint ? ` — Fix: ${f.fixHint}` : '';
        lines.push(`- [${f.severity}] ${f.boardId} ${f.id}${uePart}: ${f.message}${fixPart}`);
      }
      if (sortedFindings.length > maxInlineFindings) {
        lines.push(`...and ${sortedFindings.length - maxInlineFindings} more in .design/.eval/latest.json`);
      }
      return okResult(lines.join('\n'), res                                      );
    },
  );

  // 11. Export (cross-module contract: runtime/src/export/index.ts)
  server.registerTool(
    {
      name: 'design_export',
      title: 'Export Design Artifact',
      description:
        'Compile .design/ boards into pptx-editable, pptx-screenshots, pdf, standalone-html, review-bundle, handoff, figma-svg, figma-ir, claude-bundle, claude-canvas-html, claude-design-system, or claude-design (alias of claude-bundle). Callable from both model and app UI (including mobile Share Sheet). Claude Design formats default privacyMode to "block".',
      inputSchema: {
        type: 'object',
        required: ['format'],
        properties: {
          workspaceRoot: { type: 'string' },
          format: {
            type: 'string',
            enum: [
              'pptx-editable',
              'pptx-screenshots',
              'pdf',
              'standalone-html',
              'review-bundle',
              'handoff',
              'figma-svg',
              'figma-ir',
              'claude-design',
              'claude-bundle',
              'claude-canvas-html',
              'claude-design-system',
            ],
          },
          boardIds: { type: 'array', items: { type: 'string' } },
          outputPath: { type: 'string' },
          privacyMode: { type: 'string', enum: ['block', 'redact', 'warn'] },
        },
      },
      _meta: { ui: { visibility: ['model', 'app'] } },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../export/index.js');
      const format = String(args.format ?? 'standalone-html')                ;
      const privacyMode =
        args.privacyMode === 'block' || args.privacyMode === 'redact' || args.privacyMode === 'warn'
          ? args.privacyMode
          : undefined;
      const res = await mod.exportDesign(workspaceRoot, {
        format,
        boardIds: Array.isArray(args.boardIds)
          ? args.boardIds.filter((x)              => typeof x === 'string')
          : undefined,
        outputPath: typeof args.outputPath === 'string' ? args.outputPath : undefined,
        ...(privacyMode ? { privacyMode } : {}),
      });
      return okResult(
        `Exported ${res.format} -> ${res.outputPath} (warnings: ${res.warnings.length})`,
        res                                      ,
      );
    },
  );

  // 11b. Import from Claude Design (single HTML, handoff zip/dir, or image/PDF exports)
  server.registerTool(
    {
      name: 'design_import_claude',
      title: 'Import from Claude Design',
      description:
        'Import a Claude Design artifact (multi-page project .zip with canvas.json, single-file __bundler or standalone HTML, directory handoff bundle, or PNG/JPG/WebP export) into .design/, syncing Claude Pages, preserving approved/locked boards, extracting tokens/tweaks/sticky-notes, and compiling boards.',
      inputSchema: {
        type: 'object',
        required: ['sourcePath'],
        properties: {
          workspaceRoot: { type: 'string', description: 'Workspace directory containing .design/' },
          sourcePath: {
            type: 'string',
            description:
              'Path to a Claude Design project .zip (with canvas.json), single-file HTML, directory handoff bundle, or image export',
          },
          mode: {
            type: 'string',
            enum: ['auto', 'html', 'bundle', 'images'],
            description: 'Import mode (default: auto)',
          },
          sectionTitle: {
            type: 'string',
            description: 'Optional canvas section title for imported boards',
          },
          pageId: {
            type: 'string',
            description: 'Optional target AGY Design page ID for imported boards (overrides inferred page)',
          },
          pageName: {
            type: 'string',
            description: 'Optional target AGY Design page name (creates or reuses a matching CanvasPage)',
          },
          preservePages: {
            type: 'boolean',
            description:
              'Sync multi-page structure from Claude Design canvas.json, manifest.json, HTML data-page, or subdirectories (default: true)',
          },
          extractTokens: {
            type: 'boolean',
            description: 'Extract CSS custom properties into .design/tokens.json (default: true)',
          },
          extractTweaks: {
            type: 'boolean',
            description: 'Extract Claude Edit Mode tweaks into .design/tweaks.json (default: true)',
          },
          importStickyNotes: {
            type: 'boolean',
            description: 'Import Claude sticky notes as canvas review comments (default: true)',
          },
          preserveApproved: {
            type: 'boolean',
            description:
              'Never overwrite approved/locked boards; branch a new draft copy instead (default: true)',
          },
          overwriteModifiedDrafts: {
            type: 'boolean',
            description:
              'Allow overwriting locally modified draft boards instead of branching (default: false)',
          },
          dryRun: {
            type: 'boolean',
            description: 'Preview import plan without writing files (default: false)',
          },
          fetchRemoteAssets: {
            type: 'boolean',
            description: 'Fetch remote assets instead of inserting offline placeholders (default: false)',
          },
        },
      },
      _meta: { ui: { visibility: ['model', 'app'] } },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const sourcePath = typeof args.sourcePath === 'string' ? args.sourcePath.trim() : '';
      if (!sourcePath) {
        throw new Error('ERR_INVALID_SOURCE_PATH: sourcePath is required');
      }
      const mode                               =
        args.mode === 'auto' || args.mode === 'html' || args.mode === 'bundle' || args.mode === 'images'
          ? args.mode
          : undefined;
      const report = await importFromClaudeDesign(workspaceRoot, {
        sourcePath,
        ...(mode ? { mode } : {}),
        ...(typeof args.sectionTitle === 'string' ? { sectionTitle: args.sectionTitle } : {}),
        ...(typeof args.pageId === 'string' ? { pageId: args.pageId } : {}),
        ...(typeof args.pageName === 'string' ? { pageName: args.pageName } : {}),
        ...(typeof args.preservePages === 'boolean' ? { preservePages: args.preservePages } : {}),
        ...(typeof args.extractTokens === 'boolean' ? { extractTokens: args.extractTokens } : {}),
        ...(typeof args.extractTweaks === 'boolean' ? { extractTweaks: args.extractTweaks } : {}),
        ...(typeof args.importStickyNotes === 'boolean'
          ? { importStickyNotes: args.importStickyNotes }
          : {}),
        ...(typeof args.preserveApproved === 'boolean'
          ? { preserveApproved: args.preserveApproved }
          : {}),
        ...(typeof args.overwriteModifiedDrafts === 'boolean'
          ? { overwriteModifiedDrafts: args.overwriteModifiedDrafts }
          : {}),
        ...(typeof args.dryRun === 'boolean' ? { dryRun: args.dryRun } : {}),
        ...(typeof args.fetchRemoteAssets === 'boolean'
          ? { fetchRemoteAssets: args.fetchRemoteAssets }
          : {}),
      });
      const created = report.boards.filter((b) => b.action === 'created').length;
      const updated = report.boards.filter((b) => b.action === 'updated').length;
      const branched = report.boards.filter((b) => b.action === 'branched').length;
      const skipped = report.boards.filter((b) => b.action === 'skipped').length;
      const prefix = report.dryRun ? '[dry-run] ' : '';
      const pagesPart = report.pagesSynced.length > 0 ? `, ${report.pagesSynced.length} pages synced` : '';
      const summary =
        `${prefix}Imported Claude Design (${report.detectedMode}): ` +
        `${report.boards.length} boards (${created} created, ${updated} updated, ${branched} branched, ${skipped} skipped)${pagesPart}, ` +
        `${report.tokensExtracted} tokens, ${report.tweaksExtracted} tweaks, ` +
        `${report.commentsImported} comments, ${report.diagnostics.length} diagnostics (rev ${report.rev}).`;
      return okResult(summary, report                                      );
    },
  );

  // 12. 3D Render (cross-module contract: runtime/src/export/index.ts)
  server.registerTool(
    {
      name: 'design_render_3d',
      title: 'Render 3D Stage',
      description: 'Render a .scene.json 3D board using headless Blender (if installed) or pure Three.js fallback.',
      inputSchema: {
        type: 'object',
        required: ['boardId'],
        properties: {
          workspaceRoot: { type: 'string' },
          boardId: { type: 'string' },
          engine: { type: 'string', enum: ['auto', 'blender', 'three'] },
          views: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../export/index.js');
      const res = await mod.render3dScene(workspaceRoot, {
        boardId: String(args.boardId ?? ''),
        engine:
          args.engine === 'blender' || args.engine === 'three' || args.engine === 'auto'
            ? args.engine
            : 'auto',
        views: Array.isArray(args.views)
          ? args.views.filter((x)              => typeof x === 'string')
          : undefined,
        pluginRoot,
      });
      return okResult(
        `Rendered 3D board via ${res.engineUsed} (${res.renders.length} renders${res.glbPath ? `, glb: ${res.glbPath}` : ''})`,
        res                                      ,
      );
    },
  );

  // 13. List UE Spec Templates
  server.registerTool(
    {
      name: 'design_list_spec_templates',
      title: 'List UE Spec Templates',
      description: 'List platform-calibrated UE specification templates under templates/ue-spec/.',
      inputSchema: { type: 'object', properties: {} },
    },
    async () => {
      const templates = listUeSpecTemplates(pluginRoot);
      return okResult(
        `Available UE spec templates (${templates.length}): ${templates.map((t) => `${t.id} (${t.platform})`).join(', ')}`,
        { templates },
      );
    },
  );

  // 14. Initialize UE Spec from Template (supports custom-blank + customSpec collaborative authoring; callable by model & app)
  server.registerTool(
    {
      name: 'design_init_spec_from_template',
      title: 'Initialize Project UE Spec',
      description:
        'Lock a user+LLM co-authored project UE spec (defaulting to custom-blank with customSpec overrides, or starting from a platform geometry scaffold) into .design/ue-spec.json, DTCG tokens.json, @layer tokens tokens.css, DESIGN.md, live Tweaks controls, and 00-ue-spec-sheet.html.',
      _meta: { ui: { visibility: ['model', 'app'] } },
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          templateId: {
            type: 'string',
            description:
              'Optional scaffold ID (defaults to custom-blank; also supports mobile-ios, mobile-android, web-saas, miniprogram)',
          },
          brandName: { type: 'string' },
          brandAccent: { type: 'string', description: 'Hex brand accent color (#RGB or #RRGGBB)' },
          density: { type: 'string', enum: ['compact', 'comfortable', 'spacious'] },
          cornerStyle: { type: 'string', enum: ['sharp', 'rounded', 'pill'] },
          motionFeel: { type: 'string', enum: ['crisp', 'fluid', 'reduced'] },
          customSpec: {
            type: 'object',
            description:
              'User+LLM co-authored overrides deep-merged over the scaffold: styleBrief, colors, typography, spacing, radii, motion (durationsMs, easings, springs), interaction (minTouchTargetPx, states, waitThresholds, toastDurations), authorityOrder, semanticStates, popupLadder, terminology, components, activePacks.',
          },
          createSpecBoard: { type: 'boolean', description: 'Generate 00-ue-spec-sheet.html board (default true)' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const templateId =
        typeof args.templateId === 'string' && args.templateId.trim()
          ? args.templateId.trim()
          : 'custom-blank';
      const customSpec =
        args.customSpec && typeof args.customSpec === 'object' && !Array.isArray(args.customSpec)
          ? (args.customSpec                         )
          : undefined;
      const res = await initUeSpecFromTemplate(pluginRoot, workspaceRoot, {
        templateId,
        brandName: typeof args.brandName === 'string' ? args.brandName : undefined,
        brandAccent: typeof args.brandAccent === 'string' ? args.brandAccent : undefined,
        density:
          args.density === 'compact' || args.density === 'comfortable' || args.density === 'spacious'
            ? (args.density                 )
            : undefined,
        cornerStyle:
          args.cornerStyle === 'sharp' || args.cornerStyle === 'rounded' || args.cornerStyle === 'pill'
            ? (args.cornerStyle                     )
            : undefined,
        motionFeel:
          args.motionFeel === 'crisp' || args.motionFeel === 'fluid' || args.motionFeel === 'reduced'
            ? (args.motionFeel                    )
            : undefined,
        customSpec,
        createSpecBoard: typeof args.createSpecBoard === 'boolean' ? args.createSpecBoard : true,
      });
      let previewFile                    ;
      if (res.specBoardId) {
        const preview = writeStandaloneBoardPreview(workspaceRoot, res.specBoardId, { pluginRoot });
        previewFile = preview.previewFile;
      }
      return okResult(
        `Initialized UE Spec from "${templateId}" (${res.tokenCount} tokens, packs: ${res.activePacks.join(', ') || 'custom'}${res.specBoardId ? `, board: ${res.specBoardId}` : ''}${previewFile ? `, preview: ${previewFile}` : ''}).`,
        {
          ...(res                                      ),
          ...(previewFile ? { previewFile } : {}),
        },
      );
    },
  );

  // 15. Lifecycle: Set Board Status (enforces approved freeze / ERR_BOARD_FROZEN)
  server.registerTool(
    {
      name: 'design_set_board_status',
      title: 'Set Board Lifecycle Status',
      description:
        'Transition a board across draft -> in-review -> approved (frozen) -> implemented -> archived. Reopening an approved board requires forceReopen: true.',
      inputSchema: {
        type: 'object',
        required: ['boardId', 'status'],
        properties: {
          workspaceRoot: { type: 'string' },
          boardId: { type: 'string' },
          status: { type: 'string', enum: ['draft', 'in-review', 'approved', 'implemented', 'archived'] },
          by: { type: 'string' },
          note: { type: 'string' },
          forceReopen: { type: 'boolean' },
          reason: { type: 'string' },
          supersededBy: {
            type: 'string',
            description: 'Optional replacement board ID when archiving/retiring a board; emits a tombstone redirect in RETIRED.md and handoff.',
          },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await setBoardStatus(
        workspaceRoot,
        String(args.boardId ?? ''),
        String(args.status ?? 'draft')               ,
        {
          by: typeof args.by === 'string' ? args.by : undefined,
          note: typeof args.note === 'string' ? args.note : undefined,
          forceReopen: args.forceReopen === true,
          reason: typeof args.reason === 'string' ? args.reason : undefined,
          supersededBy: typeof args.supersededBy === 'string' ? args.supersededBy : undefined,
        },
      );
      return okResult(
        `Board "${String(args.boardId)}" status -> ${String(res.status)} (rev=${String(res.rev)})`,
        res,
      );
    },
  );

  // 16. Lifecycle: Branch Board (copy-on-edit from approved/frozen boards)
  server.registerTool(
    {
      name: 'design_branch_board',
      title: 'Branch Artboard',
      description: 'Create an editable draft copy of a board (including approved/frozen boards) with lineage metadata.',
      inputSchema: {
        type: 'object',
        required: ['sourceBoardId'],
        properties: {
          workspaceRoot: { type: 'string' },
          sourceBoardId: { type: 'string' },
          newId: { type: 'string' },
          label: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await branchBoard(workspaceRoot, String(args.sourceBoardId ?? ''), {
        newId: typeof args.newId === 'string' ? args.newId : undefined,
        label: typeof args.label === 'string' ? args.label : undefined,
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
      });
      const board = res.board                               ;
      return okResult(`Branched "${String(args.sourceBoardId)}" -> "${board?.id ?? ''}"`, res);
    },
  );

  // 17. Promote Exploration to Canonical Board
  server.registerTool(
    {
      name: 'design_promote_exploration',
      title: 'Promote Exploration Board',
      description: 'Promote an exploration board into canonical .design/boards/ as a draft board.',
      inputSchema: {
        type: 'object',
        required: ['explorationSlug', 'boardId'],
        properties: {
          workspaceRoot: { type: 'string' },
          explorationSlug: { type: 'string' },
          boardId: { type: 'string' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await promoteExploration(
        workspaceRoot,
        String(args.explorationSlug ?? ''),
        String(args.boardId ?? ''),
      );
      return okResult(`Promoted exploration "${String(args.explorationSlug)}" / "${String(args.boardId)}"`, res);
    },
  );

  // 18. Migrate Topology to Format v2 Sharded Storage
  server.registerTool(
    {
      name: 'design_migrate_topology',
      title: 'Migrate .design/ to Format v2',
      description:
        'Migrate monolithic v1 canvas.json into Git-conflict-free Format v2 sharded project.json + boards/*.meta.json + flows/*.edges.json + .local/session.json.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          projectSlug: { type: 'string' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await migrateTopologyToV2(workspaceRoot, {
        projectSlug: typeof args.projectSlug === 'string' ? args.projectSlug : undefined,
      });
      return okResult(
        res.migrated
          ? `Migrated ${res.boardsMigrated} boards to Format v2 sharded storage.`
          : `Already at Format v${res.formatVersion} (${res.boardsMigrated} boards).`,
        res                                      ,
      );
    },
  );

  // 19. Upsert Reusable Project Component (<ag-part>)
  server.registerTool(
    {
      name: 'design_upsert_component',
      title: 'Create or Update Reusable Component',
      description:
        'Save a reusable zero-CDN HTML partial under .design/components/<name>.html (and optional separated .design/components/<name>.css) for <ag-part src="<name>"> reuse across screens.',
      inputSchema: {
        type: 'object',
        required: ['name', 'html'],
        properties: {
          workspaceRoot: { type: 'string' },
          name: { type: 'string' },
          html: { type: 'string' },
          css: {
            type: 'string',
            description: 'Optional separated component stylesheet persisted to .design/components/<name>.css',
          },
          codeRef: { type: 'string' },
          version: { type: 'number' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = upsertComponent(workspaceRoot, {
        name: String(args.name ?? ''),
        html: String(args.html ?? ''),
        css: typeof args.css === 'string' ? args.css : undefined,
        codeRef: typeof args.codeRef === 'string' ? args.codeRef : undefined,
        version: typeof args.version === 'number' ? args.version : undefined,
      });
      const cssNote = res.cssFile ? `, css=${res.cssFile}` : '';
      return okResult(
        `Saved component "${res.meta.name}" v${res.meta.version}${cssNote} (dependent boards: ${res.dependentBoardIds.length}).`,
        res                                      ,
      );
    },
  );

  // 20. Detach Reusable Component Instance
  server.registerTool(
    {
      name: 'design_detach_component',
      title: 'Detach Component Instance',
      description: 'Replace one <ag-part> instance inside a board with its expanded independent HTML+CSS.',
      inputSchema: {
        type: 'object',
        required: ['boardId', 'instanceUeId'],
        properties: {
          workspaceRoot: { type: 'string' },
          boardId: { type: 'string' },
          instanceUeId: { type: 'string' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = detachComponent(
        workspaceRoot,
        String(args.boardId ?? ''),
        String(args.instanceUeId ?? ''),
      );
      return okResult(
        `Detached component instance "${res.instanceUeId}" in board "${res.boardId}".`,
        res                                      ,
      );
    },
  );

  // 21. Link Board to Production Code & Tickets (cross-module: indexer/traceability.ts)
  server.registerTool(
    {
      name: 'design_link_code',
      title: 'Link Board to Code & Ticket',
      description: 'Record Design <-> Code <-> Ticket traceability on a board sidecar meta for 5-vector drift detection.',
      inputSchema: {
        type: 'object',
        required: ['boardId', 'path'],
        properties: {
          workspaceRoot: { type: 'string' },
          boardId: { type: 'string' },
          path: { type: 'string' },
          symbol: { type: 'string' },
          platform: { type: 'string' },
          ticketRef: { type: 'string' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../indexer/traceability.js');
      const res = await mod.linkBoardToCode(workspaceRoot, {
        boardId: String(args.boardId ?? ''),
        path: String(args.path ?? ''),
        symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
        platform: typeof args.platform === 'string' ? args.platform : undefined,
        ticketRef: typeof args.ticketRef === 'string' ? args.ticketRef : undefined,
      });
      return okResult(
        `Linked board "${res.boardId}" -> ${String(args.path)} (${res.codeRefsCount} refs in ${res.metaPath}).`,
        res                                      ,
      );
    },
  );

  // 22. Create Release Snapshot Manifest (cross-module: export/release.ts)
  server.registerTool(
    {
      name: 'design_release',
      title: 'Create Design Release',
      description: 'Write committed .design/releases/<tag>/release.json manifest with cryptographic sourceHashes and GC root pinning.',
      inputSchema: {
        type: 'object',
        required: ['tag'],
        properties: {
          workspaceRoot: { type: 'string' },
          tag: { type: 'string' },
          note: { type: 'string' },
          boardIds: { type: 'array', items: { type: 'string' } },
          pinned: { type: 'boolean' },
          includeSpec: { type: 'boolean' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../export/release.js');
      const res = await mod.createDesignRelease(workspaceRoot, {
        tag: String(args.tag ?? ''),
        note: typeof args.note === 'string' ? args.note : undefined,
        boardIds: Array.isArray(args.boardIds)
          ? args.boardIds.filter((x)              => typeof x === 'string')
          : undefined,
        pinned: typeof args.pinned === 'boolean' ? args.pinned : true,
        includeSpec: typeof args.includeSpec === 'boolean' ? args.includeSpec : undefined,
      });
      return okResult(
        `Created release "${res.tag}" (${res.boardCount} boards) -> ${res.releasePath}`,
        res                                      ,
      );
    },
  );

  // 23. Check Deliverable Staleness (cross-module: export/release.ts)
  server.registerTool(
    {
      name: 'design_check_staleness',
      title: 'Check Deliverable Staleness',
      description: 'Compare current .design/ source hashes against exports-manifest.json or a release tag.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          tag: { type: 'string' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../export/release.js');
      const res = await mod.checkDeliverableStaleness(workspaceRoot, {
        tag: typeof args.tag === 'string' ? args.tag : undefined,
      });
      return okResult(
        `Deliverable status: ${res.status} (staleTargets: ${res.staleTargets.join(', ') || 'none'})`,
        res                                      ,
      );
    },
  );

  // 24. Safe Garbage Collection (storage/gc.ts)
  server.registerTool(
    {
      name: 'design_gc',
      title: 'Garbage Collect Design Workspace',
      description:
        'Safe mark-and-sweep GC (dryRun: true by default) sweeping stale .cache/, excess .eval/, orphaned snapshots, and unreferenced assets to 14-day .trash/ while protecting .local/ and pinned releases.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          dryRun: { type: 'boolean' },
          maxEvalRuns: { type: 'number' },
          trashRetentionDays: { type: 'number' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await runDesignGc(workspaceRoot, {
        dryRun: typeof args.dryRun === 'boolean' ? args.dryRun : true,
        maxEvalRuns: typeof args.maxEvalRuns === 'number' ? args.maxEvalRuns : undefined,
        trashRetentionDays: typeof args.trashRetentionDays === 'number' ? args.trashRetentionDays : undefined,
      });
      return okResult(
        `GC (${res.dryRun ? 'dry-run' : 'applied'}): ${res.candidates.length} candidates (${res.freedBytes} B), ${res.protectedRoots} protected roots.`,
        res                                      ,
      );
    },
  );

  // 25. Privacy & Secret Pre-Export Scan (cross-module: export/privacy.ts)
  server.registerTool(
    {
      name: 'design_privacy_scan',
      title: 'Scan Design Artifacts for Secrets/PII',
      description: 'Scan .design/ HTML, JSON, and .glb metadata for API keys, PII, Luhn cards, and local paths.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          boardIds: { type: 'array', items: { type: 'string' } },
          mode: { type: 'string', enum: ['block', 'redact', 'warn'] },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../export/privacy.js');
      const res = await mod.scanDesignPrivacy(workspaceRoot, {
        boardIds: Array.isArray(args.boardIds)
          ? args.boardIds.filter((x)              => typeof x === 'string')
          : undefined,
        mode:
          args.mode === 'block' || args.mode === 'redact' || args.mode === 'warn'
            ? args.mode
            : 'warn',
      });
      return okResult(
        `Privacy scan (${res.mode}): passed=${res.passed}, findings=${res.findings.length}, redacted=${res.redactedCount}.`,
        res                                      ,
      );
    },
  );

  // 26. Import Stakeholder Review Feedback (cross-module: export/index.ts)
  server.registerTool(
    {
      name: 'design_import_review_feedback',
      title: 'Import Review Bundle Feedback',
      description: 'Ingest stakeholder review-feedback.json exported from a zero-server review-bundle into .design/ comments.',
      inputSchema: {
        type: 'object',
        required: ['feedback'],
        properties: {
          workspaceRoot: { type: 'string' },
          feedback: { type: 'string', description: 'Path to review-feedback.json or raw JSON string' },
        },
      },
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mod = await import('../export/index.js');
      const res = await mod.importReviewFeedback(workspaceRoot, String(args.feedback ?? ''));
      return okResult(
        `Imported ${res.importedCount} feedback items across ${res.boardsUpdated.length} boards.`,
        res                                      ,
      );
    },
  );

  // === APP-ONLY TOOLS (visibility: ["app"] — NEVER enter model trajectory) ===

  server.registerTool(
    {
      name: 'design_app_get_boards',
      description: 'App-only: hydrate compiled board payloads + resolved tokens/packs/tweaks/comments.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          boardIds: { type: 'array', items: { type: 'string' } },
          includeShared: { type: 'boolean' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const manifest = readManifest(workspaceRoot);
      const requested = Array.isArray(args.boardIds)
        ? args.boardIds.filter((x)              => typeof x === 'string')
        : Object.keys(manifest.boards);
      const boards = requested
        .filter((id) => Boolean(manifest.boards[id]))
        .map((id) => compileBoard(workspaceRoot, id));

      const includeShared = args.includeShared !== false;
      const shared = includeShared
        ? {
            tokensCss: readTokensCss(workspaceRoot),
            tweaks: readTweaks(workspaceRoot),
            tweaksCss: compileTweaksToCss(readTweaks(workspaceRoot)),
            comments: readComments(workspaceRoot),
            resolvedPacks: resolveActivePacks(pluginRoot, workspaceRoot, manifest.activePacks),
          }
        : {};

      const payload = { rev: manifest.rev, boards, ...shared };
      return okResult(`Hydrated ${boards.length} boards`, payload);
    },
  );

  server.registerTool(
    {
      name: 'design_app_get_hub_previews',
      description:
        'App-only: batch-fetch real UI cover previews for Projects & Drafts Hub cards (fresh PNG/JPEG/WebP snapshots when available, otherwise compiled offline HTML/CSS + deduplicated per-project tokens/pack/tweaks styles under a strict byte budget).',
      inputSchema: {
        type: 'object',
        required: ['items'],
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['projectRoot', 'boardId'],
              properties: {
                projectRoot: { type: 'string' },
                boardId: { type: 'string' },
              },
            },
          },
          knownStyleKeys: {
            type: 'array',
            items: { type: 'string' },
          },
          maxResponseBytes: { type: 'number' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const items = Array.isArray(args.items)
        ? (args.items                                  )
            .filter((x) => x && typeof x.projectRoot === 'string' && typeof x.boardId === 'string')
            .map((x) => ({ projectRoot: String(x.projectRoot), boardId: String(x.boardId) }))
        : [];
      const knownStyleKeys = Array.isArray(args.knownStyleKeys)
        ? args.knownStyleKeys.filter((x)              => typeof x === 'string')
        : undefined;
      const maxResponseBytes =
        typeof args.maxResponseBytes === 'number' && Number.isFinite(args.maxResponseBytes)
          ? args.maxResponseBytes
          : undefined;
      const res = getHubBoardPreviews(pluginRoot, items, { knownStyleKeys, maxResponseBytes });
      return okResult(
        `Loaded ${res.previews.length} hub previews${res.truncated ? ` (${res.remainingItems.length} remaining)` : ''}`,
        res                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_get_snapshots',
      description:
        'App-only: fetch guaranteed LOD-0/LOD-1 board thumbnail data URIs (.design/snapshots/, .design/.eval/latest/shots/, or deterministic miniature SVG preview fallback for every board).',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          boardIds: { type: 'array', items: { type: 'string' } },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const boardIds = Array.isArray(args.boardIds)
        ? args.boardIds.filter((x)              => typeof x === 'string')
        : undefined;
      const snapshots = listSnapshots(workspaceRoot, boardIds);
      return okResult(`Loaded ${snapshots.length} snapshots`, { snapshots });
    },
  );

  server.registerTool(
    {
      name: 'design_app_read_asset_chunk',
      description: 'App-only: stream workspace binary assets (.glb, images, fonts) in 512 KiB base64 chunks.',
      inputSchema: {
        type: 'object',
        required: ['relPath'],
        properties: {
          workspaceRoot: { type: 'string' },
          relPath: { type: 'string' },
          offset: { type: 'number' },
          length: { type: 'number' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const chunk = readAssetChunk(
        workspaceRoot,
        String(args.relPath ?? ''),
        typeof args.offset === 'number' ? args.offset : 0,
        typeof args.length === 'number' ? args.length : undefined,
      );
      return okResult(
        `Read chunk ${chunk.offset}..${chunk.offset + chunk.length}/${chunk.totalBytes}`,
        chunk                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_apply_ops',
      description:
        'App-only: eagerly persist zero-token canvas/text/style/insert/delete/lock/tweak/token/comment ops with OCC (supports board.*, edge.*, el.setText, el.setStyle, el.insert, el.delete, el.toggleLock, tweak.set, token.set, comment.*, packs.set, camera.set).',
      inputSchema: {
        type: 'object',
        required: ['ops'],
        properties: {
          workspaceRoot: { type: 'string' },
          expectedRev: { type: 'number' },
          ops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: [
                    'board.move',
                    'board.resize',
                    'board.lock',
                    'board.hide',
                    'board.delete',
                    'edge.upsert',
                    'edge.delete',
                    'el.setText',
                    'el.setStyle',
                    'el.insert',
                    'el.delete',
                    'el.toggleLock',
                    'tweak.set',
                    'token.set',
                    'comment.upsert',
                    'comment.resolve',
                    'packs.set',
                    'camera.set',
                  ],
                },
              },
              additionalProperties: true,
            },
          },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const ops = Array.isArray(args.ops) ? (args.ops             ) : [];
      const res = applyOps(workspaceRoot, ops, {
        expectedRev: typeof args.expectedRev === 'number' ? args.expectedRev : undefined,
      });
      return okResult(
        res.ok ? `Applied ${res.appliedCount} ops (rev=${res.rev})` : `OCC conflict: ${res.conflict?.reason}`,
        res                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_poll_revision',
      description: 'App-only: lightweight revision check returning changed board IDs when disk state advances.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          lastRev: { type: 'number' },
          knownHashes: { type: 'object' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const manifest = readManifest(workspaceRoot);
      const lastRev = typeof args.lastRev === 'number' ? args.lastRev : -1;
      if (lastRev === manifest.rev) {
        return okResult('unchanged', { unchanged: true, rev: manifest.rev });
      }
      const known =
        args.knownHashes && typeof args.knownHashes === 'object'
          ? (args.knownHashes                          )
          : {};
      const changedBoardIds = Object.values(manifest.boards)
        .filter((b) => known[b.id] !== b.contentHash)
        .map((b) => b.id);
      return okResult(`Revision advanced to ${manifest.rev}`, {
        unchanged: false,
        rev: manifest.rev,
        tokensHash: manifest.tokensHash,
        tweaksHash: manifest.tweaksHash,
        activePacks: manifest.activePacks,
        changedBoardIds,
        manifest,
      });
    },
  );

  server.registerTool(
    {
      name: 'design_app_list_projects',
      description: 'App-only: list single/multi-project/federated design projects for the global Design Library.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          includeArchived: { type: 'boolean' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await listProjects(workspaceRoot, {
        includeArchived: args.includeArchived === true,
      });
      return okResult(`Found ${res.projects.length} design projects`, res                                      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_set_active_project',
      description: 'App-only: persist activeProjectRoot in the global registry and return the bound project summary and manifest.',
      inputSchema: {
        type: 'object',
        required: ['workspaceRoot'],
        properties: {
          workspaceRoot: { type: 'string' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const res = setActiveProject(String(args.workspaceRoot ?? ''));
      return okResult(
        `Active project bound to "${res.project.title}" (${res.activeProjectRoot}).`,
        res                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_manage_project',
      description: 'App-only: rename, archive, unarchive, or safely delete a registered design project.',
      inputSchema: {
        type: 'object',
        required: ['workspaceRoot', 'action'],
        properties: {
          workspaceRoot: { type: 'string' },
          action: { type: 'string', enum: ['rename', 'archive', 'unarchive', 'delete'] },
          title: { type: 'string' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const action = String(args.action ?? '')                       ;
      const res = manageDesignProject({
        workspaceRoot: String(args.workspaceRoot ?? ''),
        action,
        title: typeof args.title === 'string' ? args.title : undefined,
      });
      return okResult(
        `Project ${res.action} completed for ${res.workspaceRoot}.`,
        res                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_list_all_drafts',
      description: 'App-only: aggregate boards across all non-archived design projects with filtering and status counts.',
      inputSchema: {
        type: 'object',
        properties: {
          workspaceRoot: { type: 'string' },
          status: { type: 'string' },
          platform: { type: 'string' },
          projectRoot: { type: 'string' },
          query: { type: 'string' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const res = await listAllDrafts(workspaceRoot, {
        status: typeof args.status === 'string' ? args.status : undefined,
        platform: typeof args.platform === 'string' ? args.platform : undefined,
        projectRoot: typeof args.projectRoot === 'string' ? args.projectRoot : undefined,
        query: typeof args.query === 'string' ? args.query : undefined,
      });
      return okResult(
        `Found ${res.totalCount} drafts across projects.`,
        res                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_bulk_update_boards',
      description: 'App-only: bulk approve, archive, delete, or safely move boards across design projects.',
      inputSchema: {
        type: 'object',
        required: ['action', 'items'],
        properties: {
          action: { type: 'string', enum: ['approve', 'archive', 'delete', 'move'] },
          items: {
            type: 'array',
            items: {
              type: 'object',
              required: ['projectRoot', 'boardId'],
              properties: {
                projectRoot: { type: 'string' },
                boardId: { type: 'string' },
              },
            },
          },
          targetProjectRoot: { type: 'string' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const action = String(args.action ?? '')                   ;
      const items = Array.isArray(args.items) ? (args.items                     ) : [];
      const res = await bulkUpdateBoards({
        action,
        items,
        targetProjectRoot: typeof args.targetProjectRoot === 'string' ? args.targetProjectRoot : undefined,
      });
      return okResult(
        `Bulk ${res.action}: updated ${res.updatedCount} boards (${res.errors.length} errors).`,
        res                                      ,
      );
    },
  );

  server.registerTool(
    {
      name: 'design_app_get_diff_pair',
      description: 'App-only: fetch Visual + Structural data-ue-id diff pair for boards, git revisions, or live app screenshots.',
      inputSchema: {
        type: 'object',
        required: ['mode', 'boardId'],
        properties: {
          workspaceRoot: { type: 'string' },
          mode: { type: 'string', enum: ['git', 'boards', 'live'] },
          boardId: { type: 'string' },
          compareBoardId: { type: 'string' },
          gitRef: { type: 'string' },
          liveScreenshotPath: { type: 'string' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const workspaceRoot = resolveWorkspaceRoot(args, defaultWorkspaceRoot);
      const mode =
        args.mode === 'git' || args.mode === 'boards' || args.mode === 'live' ? args.mode : 'boards';
      const res = await getDiffPair(workspaceRoot, {
        mode,
        boardId: String(args.boardId ?? ''),
        compareBoardId: typeof args.compareBoardId === 'string' ? args.compareBoardId : undefined,
        gitRef: typeof args.gitRef === 'string' ? args.gitRef : undefined,
        liveScreenshotPath:
          typeof args.liveScreenshotPath === 'string' ? args.liveScreenshotPath : undefined,
      });
      return okResult(`Prepared ${mode} diff pair for "${String(args.boardId)}"`, res);
    },
  );

  server.registerTool(
    {
      name: 'design_app_prompt_agent',
      description:
        'App-only: dispatch a design prompt to the local Antigravity ConversationService when available, falling back cleanly to clipboard mode without throwing.',
      inputSchema: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string', description: 'Prompt text to send to Antigravity Agent' },
          title: { type: 'string', description: 'Optional conversation title' },
          projectDir: { type: 'string', description: 'Optional workspace/project directory' },
        },
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      const title =
        typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'AGY Design Session';
      const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
      const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();

      if (!prompt) {
        const payload = {
          dispatched: false,
          mode: 'clipboard_fallback',
          prompt: '',
          reason: 'Prompt text is empty.',
        };
        return okResult('Prompt is empty; clipboard fallback.', payload);
      }

      if (!lsAddress || !csrfToken) {
        const payload = {
          dispatched: false,
          mode: 'clipboard_fallback',
          prompt,
          reason: 'Local Antigravity ConversationService environment variables are not set.',
        };
        return okResult('ConversationService unavailable; clipboard fallback.', payload);
      }

      const url = `http://${lsAddress}/product.v1.ConversationService/CreateConversation`;
      const body                          = {
        title,
        ...(process.env.ANTIGRAVITY_PROJECT_ID
          ? { projectId: process.env.ANTIGRAVITY_PROJECT_ID }
          : {}),
        tags: ['agy-design'],
        prompt: [{ text: prompt }],
      };

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrfToken,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(4000),
        });

        if (res.ok) {
          let conversationId                = null;
          try {
            const data = (await res.json())                                      ;
            conversationId = typeof data?.conversation?.id === 'string' ? data.conversation.id : null;
          } catch {
            conversationId = null;
          }
          const payload = {
            dispatched: true,
            mode: 'conversation_service',
            conversationId,
            prompt,
          };
          return okResult(
            `Dispatched design prompt to Antigravity ConversationService${conversationId ? ` (${conversationId})` : ''}.`,
            payload,
          );
        }

        const payload = {
          dispatched: false,
          mode: 'clipboard_fallback',
          prompt,
          reason: `ConversationService returned HTTP ${res.status}.`,
        };
        return okResult(`ConversationService HTTP ${res.status}; clipboard fallback.`, payload);
      } catch (err) {
        const payload = {
          dispatched: false,
          mode: 'clipboard_fallback',
          prompt,
          reason: err instanceof Error ? err.message : String(err),
        };
        return okResult('ConversationService request failed; clipboard fallback.', payload);
      }
    },
  );

  return server;
}

const isMain =
  Boolean(process.argv[1]) &&
  (resolve(process.argv[1] ) === fileURLToPath(import.meta.url) ||
    process.argv[1] .endsWith('/mcp-server.js') ||
    process.argv[1] .endsWith('\\mcp-server.js'));

if (isMain) {
  const server = createDesignMcpServer();
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
  server.listen(process.stdin, process.stdout);
}
