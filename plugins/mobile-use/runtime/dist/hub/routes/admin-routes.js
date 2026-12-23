import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
                                                                 
import { extname, join, resolve, sep } from 'node:path';
import { runDoctor } from '../../cli/doctor.js';
import { SETUP_ALLOWED_ACTIONS,                    } from '../../cli/setup.js';
import {
  getLocalConfigFilePath,
  pruneDeadProcesses,
  readLocalConfig,
  readState,
  writeLocalConfig,
                            
} from '../../config/state.js';
                                                       
import { buildRuntimeEnv } from '../../utils/exec.js';
import { readJsonBody, sendJson,                      } from './context.js';

const UI_ASSET_MIME_TYPES                                   = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

                              
                   
                      
 

/**
 * Resolves a `/ui/*` request pathname against `uiDir` with strict path-traversal
 * and extension-allowlist protection. Returns null for any invalid, escaped,
 * symlink-escaping, non-allowlisted, or missing asset.
 */
export function resolveSafeUiAssetPath(uiDir        , pathname        )                     {
  if (!pathname.startsWith('/ui/')) return null;

  let decodedRel        ;
  try {
    decodedRel = decodeURIComponent(pathname.slice('/ui/'.length));
  } catch {
    return null;
  }

  if (
    !decodedRel ||
    decodedRel.includes('\0') ||
    decodedRel.includes('\\') ||
    decodedRel.startsWith('/')
  ) {
    return null;
  }

  const segments = decodedRel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return null;
  }

  const ext = extname(decodedRel).toLowerCase();
  const contentType = UI_ASSET_MIME_TYPES[ext];
  if (!contentType) return null;

  const baseDir = resolve(uiDir);
  const candidate = resolve(baseDir, decodedRel);
  if (!candidate.startsWith(`${baseDir}${sep}`)) return null;

  if (!existsSync(candidate)) return null;
  let stat;
  try {
    stat = statSync(candidate);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  let realBase        ;
  let realCandidate        ;
  try {
    realBase = realpathSync(baseDir);
    realCandidate = realpathSync(candidate);
  } catch {
    return null;
  }
  if (!realCandidate.startsWith(`${realBase}${sep}`)) return null;

  return { filePath: realCandidate, contentType };
}

export async function handleAdminRoutes(
  req                 ,
  res                ,
  url     ,
  ctx                 ,
)                   {
  const { pathname } = url;

  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      apiVersion: ctx.apiVersion,
      pid: process.pid,
      host: ctx.host,
      port: ctx.port,
      upstreams: {
        ios: Boolean(ctx.upstreams.ios),
        android: Boolean(ctx.upstreams.android),
      },
    });
    return true;
  }

  if (pathname === '/api/restart' && req.method === 'POST') {
    const jsEntry = join(ctx.hubDir, 'standalone.js');
    const tsEntry = join(ctx.hubDir, 'standalone.ts');
    const standaloneScript = existsSync(jsEntry) ? jsEntry : tsEntry;
    const actualPort = ctx.getActualPort();
    const projectRoot = ctx.getProjectRoot();
    sendJson(res, 200, { ok: true, restarting: true, fullReinit: true, pid: process.pid });
    setTimeout(() => {
      // Force-stop active MJPEG/WebRTC streams & managed processes so server.close() completes immediately
      ctx.skydiveEngine.dispose();
      ctx.webrtcManager.close();
      ctx.streamHub.close();
      ctx.drivers?.disposeAll();
      ctx.stopManagedPreviewProcesses({ all: true });
      let launched = false;
      const launchFresh = () => {
        if (launched) return;
        launched = true;
        const child = spawn(process.execPath, [standaloneScript], {
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            MOBILE_USE_HUB_PORT: String(actualPort),
            ...(projectRoot ? { MOBILE_USE_PROJECT_ROOT: projectRoot } : {}),
          },
        });
        child.unref();
        setTimeout(() => process.exit(0), 60);
      };
      ctx.server.close(launchFresh);
      ctx.server.closeAllConnections?.();
      setTimeout(launchFresh, 500);
    }, 120);
    return true;
  }

  if (pathname === '/api/doctor') {
    const platform = (url.searchParams.get('platform')                           ) ?? 'all';
    const report = await runDoctor(platform);
    sendJson(res, 200, { ok: true, report });
    return true;
  }

  if (pathname === '/api/config' && req.method === 'GET') {
    const env = buildRuntimeEnv();
    sendJson(res, 200, {
      ok: true,
      configPath: getLocalConfigFilePath(),
      config: await ctx.publicSettings(readLocalConfig()),
      effectiveEnv: {
        ANDROID_HOME: env.ANDROID_HOME ?? null,
        ANDROID_AVD_HOME: env.ANDROID_AVD_HOME ?? null,
        DEVELOPER_DIR: env.DEVELOPER_DIR ?? null,
      },
    });
    return true;
  }

  if (pathname === '/api/config' && req.method === 'POST') {
    const body = await readJsonBody                      (req);
    if (body.skydive?.apiKey !== undefined) {
      sendJson(res, 400, { ok: false, error: 'Use the dedicated credential endpoint.' });
      return true;
    }
    const { skydive, ...settings } = body;
    if (skydive) await ctx.credentials.save(skydive);
    const saved = writeLocalConfig(settings);
    sendJson(res, 200, { ok: true, config: await ctx.publicSettings(saved) });
    return true;
  }

  if (pathname === '/api/setup/status' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, jobs: ctx.setupRunner.listJobs() });
    return true;
  }

  if (pathname === '/api/setup/action' && req.method === 'POST') {
    const body = await readJsonBody  
                             
                          
                        
      (req);
    if (!body.action || !SETUP_ALLOWED_ACTIONS.includes(body.action)) {
      sendJson(res, 400, { ok: false, error: 'Unsupported setup action.' });
      return true;
    }
    const job = ctx.setupRunner.launch(body.action, body.platform, body.deviceId);
    sendJson(res, 202, { ok: true, job });
    return true;
  }

  if (pathname === '/api/status') {
    const state = pruneDeadProcesses(readState());
    const proj = ctx.resolveProject();
    const iosDiag = ctx.drivers
      ? (ctx.drivers.get('ios')                                                 ).getDiagnostics?.() ?? null
      : null;
    sendJson(res, 200, {
      ok: true,
      projectConfigPath: proj.path,
      projectName: proj.config.projectName ?? null,
      defaultPlatform: proj.config.defaultPlatform ?? null,
      localConfig: await ctx.publicSettings(readLocalConfig()),
      scenarios: proj.config.scenarios ?? [],
      upstreams: {
        ios: Boolean(ctx.upstreams.ios),
        iosUrl: ctx.upstreams.ios ? ['http:', '', `${ctx.upstreams.ios.host}:${ctx.upstreams.ios.port}`].join('/') : null,
        android: Boolean(ctx.upstreams.android),
      },
      lastPerf: state.lastPerf ?? {},
      diagnostics: {
        stream: ctx.streamHub.getDiagnostics(),
        video: ctx.videoHub.getDiagnostics(),
        webrtc: ctx.webrtcManager.getDiagnostics(),
        ios: iosDiag,
        maintenance: ctx.maintenanceDiag,
      },
    });
    return true;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return true;
  }

  if (pathname === '/' || pathname === '/index.html') {
    const html = readFileSync(ctx.uiHtmlPath, 'utf8');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(html);
    return true;
  }

  if (pathname.startsWith('/ui/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }
    const asset = resolveSafeUiAssetPath(ctx.uiDir, pathname);
    if (!asset) {
      sendJson(res, 404, { ok: false, error: `Not found: ${pathname}` });
      return true;
    }
    const content = readFileSync(asset.filePath);
    res.writeHead(200, {
      'content-type': asset.contentType,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(content);
    }
    return true;
  }

  return false;
}
